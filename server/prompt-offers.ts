import { withDaemon, type Daemon } from "./daemon";
import type { PromptRecord } from "./session-prompt";

/**
 * Which workspace text a session was given (`hook-state/prompt-<agent>.json`). A text put in a system prompt is only
 * offered: since Paseo 0.18 (getpaseo/paseo#10106) a plugin reload runs `agent.open.before` again for an open session
 * and keeps only its tools, and a real open can fail after the handler. 2026-12-24, v2.10.1: the re-run was recorded as
 * given, so an agent never got instructions that had changed before the reload.
 *
 * The request says nothing about which open it is (`reason: "refresh"` for a re-attach and a reopen alike). The agent's
 * status does: Paseo sets `initializing` only when a launched session takes over, and that makes the offer given.
 * While it isn't certain (the status was never seen, the worker stopped, the connection dropped), the next Follow-up
 * tool result gives the text once more, then never again for that text.
 */
type Connect = <T>(work: (client: Daemon) => Promise<T>) => Promise<T>;
type AgentUpdate = { type?: string; payload?: { agent?: { id?: string; status?: string } } };
type Observing = Daemon & {
  connectionState?: { status?: string };
  observeAgents(options: object): { ready: Promise<unknown>; subscribe(listener: { snapshot(): void; update(message: AgentUpdate): void; error?(): void }): unknown; release(): Promise<unknown> };
};
export type LaunchWatch = { alive(): boolean; end(): void };

/** How long an open waits for the watch. Past it the open goes on, and its text isn't certain. */
export const WATCH_READY_MS = 2_000;

/**
 * Tells of launched sessions on the worker's own connection, held open until `end`. Paseo filters it, so only an agent
 * that starts sends anything. It reads the directory; no agent is loaded or woken. Null when it can't start in time.
 */
export function watchLaunches(launched: (agentId: string) => void, connect: Connect = withDaemon, readyMs = WATCH_READY_MS): Promise<LaunchWatch | null> {
  let finish = () => {}; const ended = new Promise<void>(resolve => { finish = resolve; });
  return new Promise(resolve => {
    const late = setTimeout(() => { finish(); resolve(null); }, readyMs);
    const none = () => { clearTimeout(late); finish(); resolve(null); };
    connect(async client => {
      const observed = (client as Observing).observeAgents({ filter: { statuses: ["initializing"] } });
      let failed = false;
      try {
        observed.subscribe({ snapshot() {}, error() { failed = true; }, update(message) {
          const agent = message.payload?.agent;
          if (message.type === "agent_update" && agent?.id && agent.status === "initializing") launched(agent.id);
        } });
        await Promise.race([observed.ready, ended]);
        clearTimeout(late);
        resolve({ alive: () => !failed && ((client as Observing).connectionState?.status ?? "connected") === "connected", end: finish });
        await ended;
      } finally { await observed.release().catch(() => undefined); }
    }).catch(none);
  });
}

export type OfferDeps = {
  read(agentId: string): Promise<PromptRecord | null>;
  write(agentId: string, record: PromptRecord): Promise<void>;
  watch(launched: (agentId: string) => void): Promise<LaunchWatch | null>;
};

export class PromptOffers {
  /** Offers whose launch the watch would show. Nothing runs while there are none. */
  private held = new Map<string, string>();
  private watching: LaunchWatch | null = null;
  private starting: Promise<void> | null = null;
  private stopped = false;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private deps: OfferDeps, private now = Date.now) {}

  /** One write at a time, so a launch and a tool call never record over each other. */
  private inTurn<T>(run: () => Promise<T>): Promise<T> { const next = this.tail.then(run, run); this.tail = next.catch(() => undefined); return next; }
  /** The offer is watched, so no launch seen means none happened. */
  private seen(agentId: string): boolean { return this.held.has(agentId) && !!this.watching?.alive(); }
  /** What the session surely has: "" when that isn't certain, so its text counts as changed. */
  private known(agentId: string, record: PromptRecord | null): string { return !record || record.offered !== undefined && !this.seen(agentId) ? "" : record.hash; }
  private drop(agentId: string): void { this.held.delete(agentId); if (!this.held.size) { this.watching?.end(); this.watching = null; } }
  private async watch(agentId: string): Promise<boolean> {
    if (this.stopped) return false;
    if (this.watching && !this.watching.alive()) { this.watching.end(); this.watching = null; for (const id of this.held.keys()) if (id !== agentId) this.held.delete(id); }
    if (!this.watching) await (this.starting ??= this.deps.watch(id => { void this.launched(id); }).then(w => { if (this.stopped) w?.end(); else this.watching = w; }, () => undefined).finally(() => { this.starting = null; }));
    return !!this.watching;
  }

  /** A session open puts the text with this hash in its system prompt ("" for none). */
  async opened(agentId: string, hash: string, reason?: string): Promise<void> {
    const before = await this.record(agentId);
    // An agent's first launch: no earlier session of it could run on without the text.
    if (!before && reason !== "refresh") return this.told(agentId, hash);
    const given = this.known(agentId, before);
    if (given === hash) { if (before!.offered !== undefined) await this.told(agentId, hash); return; }
    // Another text is still on offer: a launch seen now could be that one's, so it can't confirm this one.
    const other = this.held.has(agentId) && this.held.get(agentId) !== hash;
    if (other) this.drop(agentId);
    else { this.held.set(agentId, hash); if (!await this.watch(agentId)) this.drop(agentId); }
    await this.inTurn(() => this.deps.write(agentId, { hash: given, offered: hash, at: this.now() }));
  }
  /** The text with this hash was said in a tool result. */
  told(agentId: string, hash: string): Promise<void> {
    this.drop(agentId);
    return this.inTurn(() => this.deps.write(agentId, { hash, at: this.now() }));
  }
  /** The record as a tool call may trust it. */
  async given(agentId: string): Promise<PromptRecord | null> {
    const record = await this.record(agentId);
    return record && { ...record, hash: this.known(agentId, record) };
  }
  private record(agentId: string): Promise<PromptRecord | null> { return this.inTurn(() => this.deps.read(agentId).catch(() => null)); }
  private async launched(agentId: string): Promise<void> {
    const hash = this.held.get(agentId);
    if (hash === undefined) return;
    this.drop(agentId);
    await this.inTurn(async () => { if ((await this.deps.read(agentId).catch(() => null))?.offered === hash) await this.deps.write(agentId, { hash, at: this.now() }); }).catch(() => undefined);
  }
  /** The agent closed or was archived: nothing is left to see. */
  forget(agentId: string): void { this.drop(agentId); }
  stop(): void { this.stopped = true; this.held.clear(); this.watching?.end(); this.watching = null; }
}
