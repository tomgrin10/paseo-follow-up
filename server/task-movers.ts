import { ENDED_JOB_IDLE_MS, ENDED_JOB_TAIL, jobEndedUnheard } from "../shared/task-movers";
import { backgroundCount, isLoaded, LIVE_STATUSES, type LoadSignals } from "./agent-load";

/**
 * waiting-is-working-only-while-the-wait-is-alive, the worker's side (shared/task-movers.ts has the rule). Paseo can
 * keep counting a background job whose end already reached the timeline, and a Session Guard cancel can drop the turn
 * that would have answered it (2026-12-16: an agent's render job ended during a pause; the agent read "working" for
 * hours). So an agent a task reads, idle for ENDED_JOB_IDLE_MS with a background count, gets its timeline tail read
 * once per activity stamp: only loaded agents (a live count means a runtime in memory; invariant 1), never awaited by
 * the pass that asks (the answer lands on the next pass), and at most a few reads at a time.
 */
export const ENDED_READS_AT_ONCE = 3;
export const ENDED_CACHE_MAX = 500;
export const ENDED_RETRY_MS = 60_000;

export type EndedAgent = LoadSignals & { id: string; updatedAt?: string | null };
export class EndedJobs {
  private known = new Map<string, { stamp: string; ended: boolean }>();
  /** A read that failed: retried after ENDED_RETRY_MS, never cached as "not ended" (CodeRabbit on #978). */
  private failed = new Map<string, number>();
  private reading = new Set<string>();
  constructor(private tail: (agentId: string, limit: number) => Promise<readonly unknown[]>, private now = Date.now) {}
  /** Whether a candidate is worth a read: idle (not mid-turn), still counting a job, quiet long enough, and loaded. */
  private candidate(a: EndedAgent): boolean {
    if (LIVE_STATUSES.includes(a.status) || backgroundCount(a) === 0 || !isLoaded(a)) return false;
    const at = a.updatedAt ? Date.parse(a.updatedAt) : NaN;
    return Number.isFinite(at) && this.now() - at >= ENDED_JOB_IDLE_MS;
  }
  /** The ids among `agents` whose job ended unheard, as last read; starts the reads that are due. */
  ended(agents: readonly EndedAgent[]): Set<string> {
    const out = new Set<string>();
    for (const a of agents) {
      if (!this.candidate(a)) { this.known.delete(a.id); this.failed.delete(a.id); continue; }
      const stamp = a.updatedAt ?? "";
      const seen = this.known.get(a.id);
      if (seen?.stamp === stamp) { if (seen.ended) out.add(a.id); continue; }
      if (this.reading.has(a.id) || this.reading.size >= ENDED_READS_AT_ONCE) continue;
      const failedAt = this.failed.get(a.id);
      if (failedAt !== undefined && this.now() - failedAt < ENDED_RETRY_MS) continue;
      this.reading.add(a.id);
      const count = backgroundCount(a);
      void this.tail(a.id, ENDED_JOB_TAIL).then(items => {
        this.failed.delete(a.id);
        if (this.known.size >= ENDED_CACHE_MAX) this.known.delete(this.known.keys().next().value!);
        this.known.set(a.id, { stamp, ended: jobEndedUnheard(items, count) });
      }, () => {
        if (this.failed.size >= ENDED_CACHE_MAX) this.failed.delete(this.failed.keys().next().value!);
        this.failed.set(a.id, this.now());
      }).finally(() => this.reading.delete(a.id));
    }
    return out;
  }
  /** For tests: whether reads are in flight. */
  get busy(): boolean { return this.reading.size > 0; }
}
