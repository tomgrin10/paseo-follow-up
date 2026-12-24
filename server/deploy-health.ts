import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { Alert } from "../shared/alerts";
import { DEPLOY_CHECK_KEY } from "../shared/deploy-wait";
import type { DeployConfig } from "../shared/pr-workflow";
import { JsonFileStore } from "./json-file-store";

/**
 * How long each repository's deploy check has been failing (a-deploy-check-that-cant-work-says-so). The check reads
 * "unknown" on every PR while it can't be read, which looks like a slow deploy: a task waiting for one never comes due.
 * After SHOW_AFTER_MS unbroken, all of them are ONE Home row. Kept in deploy-check.json, because a plugin reload starts
 * a new worker and a count that began again with each one would never get there.
 */
export const SHOW_AFTER_MS = 3 * 3_600_000;
/** No read for this long (nothing merged is tracked any more, the machine slept): the break isn't known to be unbroken. */
export const UNSEEN_MS = 2 * 3_600_000;
/** How often a lasting failure is written again. */
const TOUCH_MS = 10 * 60_000;
const DETAIL_REPOS = 3;

const brokenSchema = z.object({
  /** A hash of the configuration that failed: a changed one is judged afresh. */
  config: z.string(),
  reason: z.string().max(400), since: z.string(), seen: z.string(),
  /** The developer's x, until the check works again or its configuration changes. */
  removedAt: z.string().nullable().default(null),
});
const fileSchema = z.object({ version: z.literal(1), repos: z.record(z.string(), brokenSchema) });
type HealthFile = z.infer<typeof fileSchema>;
export class DeployHealthStore extends JsonFileStore<HealthFile> {
  constructor(directory: string) { super({ path: join(directory, "deploy-check.json"), schema: fileSchema as never, empty: () => ({ version: 1, repos: {} }) }); }
}
const print = (config: DeployConfig) => createHash("sha256").update(JSON.stringify(config)).digest("hex").slice(0, 16);
const TITLE = "The deploy check isn't working";

export class DeployHealth {
  constructor(private d: { store: DeployHealthStore; configFor: (repo: string) => DeployConfig | undefined; now?: () => number; /** The Home row came or went. */ onChange?: () => void }) {}
  private now() { return this.d.now?.() ?? Date.now(); }

  /** One read of a repository's check: why it failed, or null when it worked. Writes only what changed. */
  async read(repo: string, reason: string | null): Promise<void> {
    const config = this.d.configFor(repo); const now = this.now(); const had = (await this.d.store.read()).repos[repo];
    if (!reason || !config) { if (had) await this.save(f => { delete f.repos[repo]; }); return; }
    const same = had && had.config === print(config) ? had : null;
    // A gap with no reads (a laptop asleep) starts the count again; the developer's x stays.
    const kept = same && now - Date.parse(same.seen) < UNSEEN_MS ? same : null;
    if (kept && kept.reason === reason && now - Date.parse(kept.seen) < TOUCH_MS) return;
    const at = new Date(now).toISOString();
    await this.save(f => { f.repos[repo] = { config: print(config), reason, since: kept?.since ?? at, seen: at, removedAt: same?.removedAt ?? null }; });
  }
  /** What Home was last told: the row comes due by the clock, between two writes, so a before and after would miss it. */
  private told = "";
  private async save(fn: (f: HealthFile) => void): Promise<void> {
    await this.d.store.mutate(fn);
    const words = this.shown(await this.d.store.read()).map(r => `${r.repo}: ${r.reason}`).join("\n");
    if (words !== this.told) { this.told = words; this.d.onChange?.(); }
  }
  private shown(f: HealthFile, removed = false) {
    const now = this.now();
    return Object.entries(f.repos).flatMap(([repo, r]) => {
      const config = this.d.configFor(repo);
      return config && print(config) === r.config && now - Date.parse(r.seen) < UNSEEN_MS && now - Date.parse(r.since) >= SHOW_AFTER_MS && !!r.removedAt === removed ? [{ repo, ...r }] : [];
    }).sort((a, b) => a.since.localeCompare(b.since) || a.repo.localeCompare(b.repo));
  }
  /** The one row for every repository whose check has been failing for a while, or null. */
  async row(): Promise<Alert | null> {
    const rows = this.shown(await this.d.store.read());
    if (!rows.length) return null;
    const more = rows.length - DETAIL_REPOS;
    const detail = `${rows.slice(0, DETAIL_REPOS).map(r => `${r.repo}: ${r.reason}`).join(" · ")}${more > 0 ? ` · and ${more} more` : ""}. Tasks that wait for a deploy stay waiting.`;
    return { source: "follow-up", key: DEPLOY_CHECK_KEY, workspaceId: null, agentId: null, title: TITLE, detail: detail.length > 700 ? `${detail.slice(0, 699)}…` : detail,
      severity: "warning", action: null, since: rows[0]!.since, expiresAt: "9999-12-31T00:00:00.000Z", failed: null };
  }
  /** The row's x (and its Undo): hidden until the check works again and breaks again. */
  async remove(undo = false): Promise<{ name: string }> {
    const rows = this.shown(await this.d.store.read(), undo);
    if (!rows.length) throw new Error(undo ? `"${TITLE}" isn't removed, so there is nothing to undo.` : `"${TITLE}" is already gone.`);
    const at = undo ? null : new Date(this.now()).toISOString();
    await this.d.store.mutate(f => { for (const r of rows) if (f.repos[r.repo]) f.repos[r.repo]!.removedAt = at; });
    return { name: `"${TITLE}"` };
  }
}
