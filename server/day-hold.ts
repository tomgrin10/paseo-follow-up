import { join } from "node:path";
import { z } from "zod";
import { heldSentence, JOB_LABEL, type AiHold, type JobId } from "../shared/activity-page";
import { resetLabel } from "../shared/usage";
import type { Hold } from "./ai-jobs";
import { JsonFileStore } from "./json-file-store";

/**
 * A hold of background AI work that lasts a day is said (a-day-long-hold-is-said): in the Activity page's Right now,
 * on Home's dot, and once to the Assistant. A short one is normal and stays on the row it holds. Only a hold by an
 * account's limit counts; the hour's own budget comes back within the hour. Checked on the summaries loop's ten-minute
 * pass: it asks `AiJobs.hold`, which reads the usage Follow-up already keeps, and never a model.
 */
export const LONG_HOLD_MS = 24 * 3_600_000;
const kept = z.object({ provider: z.string(), model: z.string().nullable(), since: z.number(), why: z.string(), until: z.string(), told: z.boolean() });
type Kept = z.infer<typeof kept>;
const fileSchema = z.object({ v: z.literal(1), holds: z.array(kept) });
type Job = { provider: string; model: string | null };
/** An agent, and which of the Activity page's jobs run on it. */
export type UsedAgent = Job & { jobs: JobId[] };

export class DayHoldStore extends JsonFileStore<z.infer<typeof fileSchema>> {
  constructor(directory: string) { super({ path: join(directory, "ai-holds.json"), schema: fileSchema, empty: () => ({ v: 1, holds: [] }) }); }
}

export class DayHolds {
  private holds: readonly (Kept & { jobs: JobId[] })[] = [];
  constructor(private d: {
    store: DayHoldStore;
    /** What background work that is on runs on now; none: nothing is asked. */
    used: () => Promise<UsedAgent[]>;
    hold: (job: Job) => Promise<Hold | null>;
    /** One notice to the Assistant, once per key. Throws while there is none. */
    tell: (text: string, key: string) => Promise<void>;
    timeZone: () => Promise<string>;
    now?: () => number;
  }) {}
  private now() { return (this.d.now ?? Date.now)(); }

  async check(): Promise<void> {
    const before = (await this.d.store.read()).holds, next: (Kept & { jobs: JobId[] })[] = [];
    for (const { jobs, ...job } of await this.d.used()) {
      const hold = await this.d.hold(job), now = this.now();
      // The same limit, whatever model asks. One whose time has passed let work run, so a hold after it is a new one.
      const was = before.find(k => k.provider === job.provider && Date.parse(k.until) > now && (k.model === job.model || k.until === hold?.until));
      // The hour's own budget answers first, so it says nothing about the account: what was known stands.
      const is = hold?.reason === "usage" ? { ...job, since: was?.since ?? now, why: hold.why, until: hold.until, told: was?.told ?? false } : hold && was ? { ...was, ...job } : null;
      const same = is && next.find(k => k.provider === is.provider && k.until === is.until);
      if (same) same.jobs = [...new Set([...same.jobs, ...jobs])]; else if (is) next.push({ ...is, jobs });
    }
    this.holds = next;
    for (const k of next) if (!k.told && this.lasted(k)) k.told = await this.tell(k).then(() => true, () => false);
    await this.d.store.mutate(f => { f.holds = next.map(({ jobs: _, ...k }) => k); });
  }
  /** The holds that have lasted a day, as the last check found them. */
  long(): AiHold[] { return this.holds.filter(k => this.lasted(k) && Date.parse(k.until) > this.now()).map(({ since, why, until, jobs }) => ({ since, why, until, jobs })); }
  private lasted(k: Kept) { return this.now() - k.since >= LONG_HOLD_MS; }
  private async tell(k: Kept & { jobs: JobId[] }): Promise<void> {
    const now = this.now(), timeZone = await this.d.timeZone();
    await this.d.tell(`[Follow-up] Background AI work (${k.jobs.map(id => JOB_LABEL[id]).join(", ")}) has waited since ${resetLabel(new Date(k.since).toISOString(), now, timeZone)}. ${heldSentence(k, now, timeZone)} `
      + "What they ask for themselves still runs. Tell the developer once, in one or two short sentences: what waits, until when, and that they can pick another agent for it in Settings → Agents. Change nothing yourself.", `ai-hold:${k.provider}:${k.since}`);
  }
}
