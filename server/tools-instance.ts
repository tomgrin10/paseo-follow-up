import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
/**
 * Native tools live in the worker process: a reload or update drops them from every open session. Each worker gets an
 * instance id and each native session records the instance that attached its tools, so the agent hook can tell an agent
 * mid-turn that its follow_ tools are gone and the bridge still works.
 *
 * Only the worker that holds worker.lock writes the file (`only-the-lock-holder-names-the-instance`): it calls `hold()`
 * once it has the lock. Every session it opens waits for that too (index.server.ts `ready`), so none is recorded under an
 * id the file doesn't have yet.
 *
 * `reattaches`: this Paseo gives the session its tools again at its next request (TOOLS_REATTACH_SINCE), so they are
 * never gone. Until this worker knows the host's version the last worker's answer stands (none: an older Paseo).
 */
export class ToolsInstance {
  readonly id = randomUUID();
  private held = false;
  private stopped = false;
  private answer: boolean | undefined;
  private written: boolean | undefined;
  constructor(private directory: string) {
    try { mkdirSync(join(directory, "hook-state"), { recursive: true, mode: 0o700 }); }
    catch { /* Without it the hook assumes the tools are attached, as before. */ }
  }
  /** This worker has the lock: its id replaces the last worker's, at once. */
  hold(): void {
    if (this.stopped) return;
    this.held = true;
    try { this.write(this.answer ?? this.lastAnswer()); } catch { /* as above */ }
  }
  /** Asks until the answer is known: `reattaches` answers undefined while it isn't, which writes nothing. */
  async ask(reattaches: () => Promise<boolean | undefined>): Promise<void> {
    if (this.stopped || this.answer !== undefined) return;
    const answer = await reattaches();
    // Asked again: a stop, or another ask, may have come first. A stopped worker's id must not replace the next one's.
    if (answer === undefined || this.stopped || this.answer !== undefined) return;
    if (this.held && answer !== this.written) this.write(answer);
    this.answer = answer;
  }
  stop(): void { this.stopped = true; }
  private get path() { return join(this.directory, "tools-instance.json"); }
  private lastAnswer(): boolean {
    try { return JSON.parse(readFileSync(this.path, "utf8")).reattaches === true; } catch { return false; /* the first worker here */ }
  }
  private write(reattaches: boolean): void {
    writeFileSync(`${this.path}.${this.id}`, JSON.stringify({ instance: this.id, ...(reattaches ? { reattaches } : {}) }), { mode: 0o600 });
    renameSync(`${this.path}.${this.id}`, this.path);
    this.written = reattaches;
  }
}
