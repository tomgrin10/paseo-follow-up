import { z } from "zod";
import { cacheAge } from "../shared/cache-age";
import { githubRepoOf } from "../shared/forge";

/**
 * Whether the version Paseo's plugin list pins can be installed (`works-well-with-is-optional`). Paseo installs a git
 * plugin's packages only when its manifest declares a `build`; a listed plugin that needs packages and declares none
 * fails on every install, so Follow-up doesn't offer it until its listed commit does. Two small public reads, the
 * plugin's own entry in Paseo's list and its manifest at that commit, only when someone looks at a place that would
 * offer it and it isn't installed. Nothing about the host is sent. An unanswered read is "don't know", never yes.
 */

/** FOLLOW_UP_PLUGIN_LIST points harness daemons at the fake list (scripts/fake-github.mjs), its manifests included. */
export const LIST_URL = "https://plugins.paseo.sh/plugins";
/** A yes is kept for the worker's life; a no is asked again after this, an unanswered read after RETRY_MS. */
export const NO_MS = 60 * 60_000;
export const RETRY_MS = 60_000;
const TIMEOUT_MS = 8_000;
const MAX_CHARS = 1_000_000;

const entrySchema = z.object({ artifact: z.object({ kind: z.literal("git"), remote: z.string().startsWith("https://"), commit: z.string().regex(/^[0-9a-f]{40}$/) }) });
const manifestSchema = z.object({ build: z.array(z.array(z.string())).min(1).optional() });

export type ListedPluginDeps = { fetch: (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>; now?: () => number; log?: (line: string) => void;
  /** Another list (tests, harness), which serves the manifests too. */
  base?: string };

const fileKey = (slug: string, file: string, words: string) => `${slug} ${file} ${words}`;

export class ListedPlugin {
  /** Each question's last answer: a plugin's `builds` by its slug, a file's words by all three. */
  private known = new Map<string, { at: number; answer: boolean | null }>();
  private reading = new Map<string, Promise<boolean | null>>();
  constructor(private deps: ListedPluginDeps) {}
  private now() { return (this.deps.now ?? Date.now)(); }

  /** What is known now, without a read: true, false, or null (not read yet, or the read failed). */
  peek(slug: string): boolean | null { return this.known.get(slug)?.answer ?? null; }
  /** Whether a read is running, so an open page looks again. */
  busy(slug: string): boolean { return this.reading.has(slug); }

  /** Whether the listed version of `slug` (owner/name in Paseo's list) declares what Paseo needs to install it. */
  builds(slug: string): Promise<boolean | null> { return this.ask(slug, slug, () => this.read(slug)); }

  /** Whether a file of the listed version has these words (an RPC's name): null while it can't be read. */
  has(slug: string, file: string, words: string): Promise<boolean | null> {
    return this.ask(fileKey(slug, file, words), `${slug}'s ${file}`, async () => (await this.text(`${await this.at(slug)}/${file}`)).includes(words));
  }
  /** `has` as far as it is known now, and whether its read is running: starts one when it is due, never waits for it. */
  hasNow(slug: string, file: string, words: string): { has: boolean | null; busy: boolean } {
    void this.has(slug, file, words);
    const key = fileKey(slug, file, words);
    return { has: this.peek(key), busy: this.busy(key) };
  }

  /** One answer, kept as long as NO_MS and RETRY_MS say; askers at once share the read. */
  private ask(key: string, what: string, read: () => Promise<boolean>): Promise<boolean | null> {
    const k = this.known.get(key);
    if (k && (k.answer === true || cacheAge(this.now(), k.at) < (k.answer === false ? NO_MS : RETRY_MS))) return Promise.resolve(k.answer);
    const running = this.reading.get(key);
    if (running) return running;
    const next = read()
      .catch((e: unknown) => { this.deps.log?.(`listed-plugin: ${what} couldn't be read: ${String((e as Error)?.message ?? e).slice(0, 200)}`); return null; })
      .then(answer => { this.known.set(key, { at: this.now(), answer }); return answer; })
      .finally(() => { this.reading.delete(key); });
    this.reading.set(key, next);
    return next;
  }

  /** Where the listed commit's files are read. */
  private async at(slug: string): Promise<string> {
    const base = this.deps.base ?? process.env.FOLLOW_UP_PLUGIN_LIST;
    const { artifact } = entrySchema.parse(await this.json(`${base ?? LIST_URL}/${slug}.json`));
    const repo = githubRepoOf(artifact.remote);
    if (!repo) throw new Error("its listed source isn't a GitHub repository");
    return `${base ? `${base}/manifests` : "https://raw.githubusercontent.com"}/${repo}/${artifact.commit}`;
  }
  private async read(slug: string): Promise<boolean> {
    return !!manifestSchema.parse(await this.json(`${await this.at(slug)}/paseo-plugin.json`)).build;
  }

  private async json(url: string): Promise<unknown> { return JSON.parse(await this.text(url)); }
  private async text(url: string): Promise<string> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    let body: string;
    try {
      const res = await this.deps.fetch(url, { signal: abort.signal });
      if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
      body = await res.text();
    } finally { clearTimeout(timer); }
    if (body.length > MAX_CHARS) throw new Error(`${new URL(url).host} answered too much`);
    return body;
  }
}
