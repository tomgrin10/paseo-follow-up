import { appendFile, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import type { State } from "../shared/model";
import { emptyLandedBook, landedBookSchema, planCloses, sourceKey, type Close, type LandedBook, type LandedSettings, type LandedWatch, type Release, type ReleaseSource } from "../shared/landed-closes";

/** Closes are hours long: one pass every five minutes is plenty, whatever the engine's tick. */
export const LANDED_PASS_GAP_MS = 5 * 60_000;
/** A release source is read at most this often, and only while a merged PR waits on it. */
export const RELEASE_READ_GAP_MS = 10 * 60_000;
export const LANDED_LOG = "landed-closes.jsonl";
export const LANDED_BOOK = "landed-closes.json";
/** The log rolls to `.1` past this size, so a long shadow never grows the data folder without bound. */
export const LANDED_LOG_MAX_BYTES = 4 * 1024 * 1024;

/** Reads one source's newest release; null when nothing is published. Throws on a failed read (the last value stays). */
export type ReleaseReader = (source: ReleaseSource) => Promise<Release | null>;

/**
 * The worker's side of landed work closing itself (shared/landed-closes.ts has the rule). After an engine pass, at most
 * every LANDED_PASS_GAP_MS, it reads the release sources merged PRs wait on (each at most every RELEASE_READ_GAP_MS),
 * plans the closes, keeps the book in `landed-closes.json` and appends every close, every first reason a due close
 * waits and every later sign of work on a closed task to `landed-closes.jsonl`. While dry run is on (it ships on) that
 * log is all that happens. Off, each close is written through `close` (the task becomes done with its evidence and
 * notice); nothing is sent to any agent: the owner hears it at its next turn end or status call.
 */
export class LandedCloses {
  private book: LandedBook | null = null;
  private saved = "";
  private lastPass = -Infinity;
  private running: Promise<void> | null = null;
  private releases: Record<string, Release | null> = {};
  private readAt = new Map<string, number>();
  private readonly bookPath: string;
  readonly logPath: string;
  constructor(directory: string, private deps: {
    snapshot: () => Promise<State>;
    /** The switch (feature landed-closes); off plans nothing and closes nothing. */
    enabled: () => Promise<boolean>;
    settings: () => Promise<LandedSettings>;
    /** Open check watches (server/check-watches.ts). */
    watches: () => Promise<LandedWatch[]>;
    readRelease: ReleaseReader;
    /** Writes the live closes; returns the ones it made (a task that changed since is left). */
    close: (closes: readonly Close[], now: number) => Promise<Close[]>;
    now?: () => number;
  }) {
    this.bookPath = join(directory, LANDED_BOOK);
    this.logPath = join(directory, LANDED_LOG);
  }
  private now(): number { return (this.deps.now ?? Date.now)(); }

  /** After an engine pass. Never throws; a pass already running is not started twice. */
  evaluate(): Promise<void> {
    const now = this.now();
    if (this.running || now - this.lastPass < LANDED_PASS_GAP_MS) return this.running ?? Promise.resolve();
    this.lastPass = now;
    this.running = this.pass(now).catch(error => console.warn(`[follow-up] couldn't plan the landed closes: ${error instanceof Error ? error.message : String(error)}`)).finally(() => { this.running = null; });
    return this.running;
  }

  /** One pass now (tests, and evaluate). */
  async pass(now = this.now()): Promise<void> {
    if (!await this.deps.enabled().catch(() => true)) return;
    const settings = await this.deps.settings();
    const state = await this.deps.snapshot();
    const watches = await this.deps.watches().catch(() => []);
    let plan = planCloses(state.workspaces, await this.read(), settings, this.releases, watches, now);
    // A merged PR waits on a release Follow-up hasn't read lately: read it, then plan again with what it found.
    const due = plan.sourcesToRead.filter(s => now - (this.readAt.get(sourceKey(s)) ?? -Infinity) >= RELEASE_READ_GAP_MS);
    if (due.length) {
      let found = false;
      for (const s of due) {
        this.readAt.set(sourceKey(s), now);
        try { const r = await this.deps.readRelease(s); if (JSON.stringify(r) !== JSON.stringify(this.releases[sourceKey(s)])) found = true; this.releases[sourceKey(s)] = r; }
        catch (error) { console.warn(`[follow-up] couldn't read the release of ${s.repo}: ${error instanceof Error ? error.message : String(error)}`); }
      }
      if (found) plan = planCloses(state.workspaces, await this.read(), settings, this.releases, watches, now);
    }
    if (plan.closes.length) {
      const made = new Set((await this.deps.close(plan.closes, now)).map(c => `${c.workspaceId}:${c.taskId}`));
      // A close the store refused (the task changed since the snapshot) leaves the book: the next pass looks again.
      for (const c of plan.closes) if (!made.has(`${c.workspaceId}:${c.taskId}`)) delete plan.book.tasks[`${c.workspaceId}:${c.taskId}`];
      plan.lines.splice(0, plan.lines.length, ...plan.lines.filter(l => l.event !== "close" || made.has(`${l.workspaceId}:${l.taskId}`)));
    }
    await this.write(plan.book);
    await this.log(plan.lines.map(l => JSON.stringify(l)));
  }

  /** workspace_status / agent_settings: the release each source last showed. */
  releasesSeen(): Readonly<Record<string, Release | null>> { return this.releases; }

  private async read(): Promise<LandedBook> {
    if (this.book) return this.book;
    let book: LandedBook;
    try { book = landedBookSchema.parse(JSON.parse(await readFile(this.bookPath, "utf8"))); this.saved = JSON.stringify(book); }
    catch { book = emptyLandedBook(); }
    return this.book = book;
  }
  private async write(book: LandedBook): Promise<void> {
    this.book = book;
    const text = JSON.stringify(book);
    if (text === this.saved) return;
    await writeFileAtomic(this.bookPath, text, { mode: 0o600 });
    this.saved = text;
  }
  private async log(lines: readonly string[]): Promise<void> {
    if (!lines.length) return;
    const size = await stat(this.logPath).then(s => s.size, () => 0);
    if (size > LANDED_LOG_MAX_BYTES) await rename(this.logPath, `${this.logPath}.1`).catch(() => undefined);
    await appendFile(this.logPath, lines.map(l => `${l}\n`).join(""), { mode: 0o600 }).catch(() => undefined);
  }
}

/** How far one registry or GitHub read may take. */
export const RELEASE_READ_TIMEOUT_MS = 8_000;
/** The npm document read for a version's publish time is refused past this size. */
export const NPM_DOC_MAX_BYTES = 16 * 1024 * 1024;

/**
 * The release reader: npm through the public registry (the dist-tags first, a few bytes; the full document, for the
 * publish time, only when the tagged version changed), a GitHub release through the worker's GitHub API (one REST read).
 * Cloud Run is the deploy check, read elsewhere.
 */
export function releaseReader(deps: { fetch?: typeof fetch; rest: (repo: string, path: string) => Promise<unknown>; registry?: string }): ReleaseReader {
  const request = deps.fetch ?? fetch;
  const registry = (deps.registry ?? "https://registry.npmjs.org").replace(/\/$/, "");
  const known = new Map<string, Release>();
  const get = async (url: string): Promise<unknown> => {
    const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), RELEASE_READ_TIMEOUT_MS);
    let text: string;
    try {
      const response = await request(url, { headers: { accept: "application/json" }, signal: abort.signal });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`registry answered ${response.status}`);
      text = await response.text();
    } finally { clearTimeout(timer); }
    if (text.length > NPM_DOC_MAX_BYTES) throw new Error("registry document too large");
    return JSON.parse(text) as unknown;
  };
  return async source => {
    if (source.kind === "npm") {
      const name = encodeURIComponent(source.package!).replace(/^%40/, "@");
      const tags = await get(`${registry}/-/package/${name}/dist-tags`) as Record<string, string> | null;
      const version = tags?.[source.tag ?? "latest"];
      if (!version) return null;
      const key = `${source.package}@${version}`;
      const cached = known.get(key);
      if (cached) return cached;
      const doc = await get(`${registry}/${name}`) as { time?: Record<string, string> } | null;
      const publishedAt = doc?.time?.[version];
      if (!publishedAt) return null;
      const release = { version, publishedAt };
      known.set(key, release);
      return release;
    }
    if (source.kind === "github-release") {
      const list = await deps.rest(source.repo, `repos/${source.repo}/releases?per_page=10`) as { tag_name?: string; published_at?: string | null; draft?: boolean; prerelease?: boolean }[] | null;
      const r = (list ?? []).find(x => !x.draft && x.published_at && (source.prerelease || !x.prerelease));
      return r ? { version: r.tag_name ?? "", publishedAt: r.published_at! } : null;
    }
    return null;
  };
}
