import { FIRST_OPEN_RETRY_MS, REOPEN_GAP_MS } from "./daemon";
/** How often a workspace whose agent Paseo doesn't list is asked about before the engine's tick has it to itself. */
export const UNLISTED_TRIES = 5;
/**
 * a-missed-open-is-followed-later: workspaces whose agent opened while Paseo couldn't be read, so nothing could say
 * whether Follow-up follows them. Each is asked about again until Paseo answers, however late that is. The tick would
 * find them too, but the governor holds it while the machine is busy, as it is when Paseo has just started.
 */
export class MissedOpens {
  private missed = new Map<string, { follow: () => Promise<boolean>; unlisted: number }>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;
  private tries = 0;
  private stopped = false;
  /** `follow` rejects when Paseo can't be read, and answers false while Paseo doesn't list the agent yet. */
  add(workspaceId: string, follow: () => Promise<boolean>): void {
    if (this.stopped) return;
    if (!this.missed.has(workspaceId)) this.missed.set(workspaceId, { follow, unlisted: 0 });
    this.tries = 0; this.schedule();
  }
  /** Paseo answers again: no need to wait for the timer. */
  now(): void {
    if (this.stopped || !this.missed.size) return;
    if (this.running) { this.again = true; return; }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null; void this.run();
  }
  stop(): void { this.stopped = true; this.missed.clear(); if (this.timer) clearTimeout(this.timer); this.timer = null; }
  private schedule(): void {
    if (this.stopped || this.running || this.timer || !this.missed.size) return;
    this.timer = setTimeout(() => { this.timer = null; void this.run(); }, Math.min(REOPEN_GAP_MS, FIRST_OPEN_RETRY_MS * 2 ** this.tries++));
    this.timer.unref?.();
  }
  private async run(): Promise<void> {
    this.running = true;
    do {
      this.again = false;
      for (const [id, open] of [...this.missed]) {
        const settled = await open.follow().catch(() => null);
        if (settled === null) break; // Paseo is away for the others too
        if (settled || ++open.unlisted >= UNLISTED_TRIES) this.missed.delete(id);
      }
    } while (this.again && !this.stopped);
    this.running = false; this.schedule();
  }
}
