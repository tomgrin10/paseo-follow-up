import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
/**
 * Native tools live in the worker process: a reload or update drops them from every open session. Each worker gets an
 * instance id and each native session records the instance that attached its tools, so the agent hook can tell an agent
 * mid-turn that its follow_ tools are gone and the bridge still works. Written synchronously, before any session can
 * open.
 *
 * `reattaches`: this Paseo gives the session its tools again at its next request (TOOLS_REATTACH_SINCE), so they are
 * never gone. Until this worker knows the host's version the last worker's answer stands (none: an older Paseo).
 */
export class ToolsInstance {
  readonly id = randomUUID();
  private last = false;
  private written: boolean | undefined;
  private done = false;
  constructor(private directory: string) {
    try { this.last = JSON.parse(readFileSync(this.path, "utf8")).reattaches === true; } catch { /* the first worker here */ }
    try { mkdirSync(join(directory, "hook-state"), { recursive: true, mode: 0o700 }); this.write(this.last); }
    catch { /* Without it the hook assumes the tools are attached, as before. */ }
  }
  /** Asks until the answer is known: `reattaches` answers undefined while it isn't, which writes nothing. */
  async ask(reattaches: () => Promise<boolean | undefined>): Promise<void> {
    if (this.done) return;
    const answer = await reattaches();
    // Asked again: a stop, or another ask, may have come first. A stopped worker's id must not replace the next one's.
    if (answer === undefined || this.done) return;
    if (answer !== this.written) this.write(answer);
    this.done = true;
  }
  stop(): void { this.done = true; }
  private get path() { return join(this.directory, "tools-instance.json"); }
  private write(reattaches: boolean): void {
    writeFileSync(`${this.path}.${this.id}`, JSON.stringify({ instance: this.id, ...(reattaches ? { reattaches } : {}) }), { mode: 0o600 });
    renameSync(`${this.path}.${this.id}`, this.path);
    this.written = reattaches;
  }
}
