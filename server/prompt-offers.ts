import { withDaemon, type Daemon } from "./daemon";
import type { PromptRecord } from "./session-prompt";

/**
 * Which workspace text a session was given (`hook-state/prompt-<agent>.json`). A text put in a system prompt is only
 * offered: since Paseo 0.17.5 (getpaseo/paseo#10106) a plugin reload runs `agent.open.before` again for an open session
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

/** How long one watch may hold the worker's connection. Past it its offers aren't certain any more. */
export const WATCH_MAX_MS = 3 * 60_000;

export class PromptOffers {
  /** Offers whose launch the watch would show. Nothing runs while there are none. */
  private held = new Map<string, string>();
  /** Agents whose open waits for the watch to start; held once the offer is on file. */
  private opening = new Set<string>();
  /** Whole texts of sessions with no system prompt, until one of their tool results carried it. */
  private owed = new Map<string, { text: string; hash: string }>();
  private watching: LaunchWatch | null = null;
  private starting: Promise<void> | null = null;
  private limit: NodeJS.Timeout | null = null;
  private stopped = false;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private deps: OfferDeps, private now = Date.now) {}

  /** One step at a time: what a step reads is still so when it writes, however many calls and launches come at once. */
  private step<T>(run: () => Promise<T>): Promise<T> { const next = this.tail.then(run, run); this.tail = next.catch(() => undefined); return next; }
  private read(agentId: string): Promise<PromptRecord | null> { return this.deps.read(agentId).catch(() => null); }
  /** The offer is watched, so no launch seen means none happened. */
  private seen(agentId: string): boolean { return this.held.has(agentId) && !!this.watching?.alive(); }
  /** What the session surely has: "" when that isn't certain, so its text counts as changed. */
  private sure(record: PromptRecord | null, seen: boolean): string { return !record || record.offered !== undefined && !seen ? "" : record.hash; }
  private unwatch(): void { if (this.limit) clearTimeout(this.limit); this.limit = null; this.watching?.end(); this.watching = null; }
  private drop(agentId: string): void { this.held.delete(agentId); this.opening.delete(agentId); if (!this.held.size && !this.opening.size) this.unwatch(); }
  private async watch(): Promise<void> {
    if (this.stopped || this.watching) return;
    await (this.starting ??= this.deps.watch(id => { void this.launched(id); }).then(started => {
      // Everything on offer may have been settled meanwhile.
      if (this.stopped || !this.opening.size) return started?.end();
      this.watching = started;
      if (started) (this.limit = setTimeout(() => { this.held.clear(); this.unwatch(); }, WATCH_MAX_MS)).unref();
    }, () => undefined).finally(() => { this.starting = null; }));
  }

  /** A session open puts the text with this hash in its system prompt ("" for none). */
  async opened(agentId: string, hash: string, reason?: string): Promise<void> {
    const before = await this.step(() => this.read(agentId));
    if (this.watching && !this.watching.alive()) { this.held.clear(); this.unwatch(); }
    const seen = this.seen(agentId);
    // Another text is still on offer: a launch seen now could be that one's, so it can't confirm this one.
    const other = this.held.has(agentId) && this.held.get(agentId) !== hash;
    // An agent's first launch: no earlier session of it could run on without the text.
    const first = !before && reason !== "refresh";
    if (other || first || this.sure(before, seen) === hash) this.drop(agentId);
    else { this.opening.add(agentId); await this.watch(); }
    await this.step(async () => {
      const record = await this.read(agentId); const given = this.sure(record, seen);
      if (first || given === hash) { this.drop(agentId); if (!record || record.offered !== undefined) await this.deps.write(agentId, { hash, at: this.now() }); }
      else {
        await this.deps.write(agentId, { hash: given, offered: hash, at: this.now() });
        if (this.opening.delete(agentId) && this.watching) this.held.set(agentId, hash);
      }
    });
  }
  /** Whether a tool result must say the text with this hash. It is recorded as said in the same step, so one call does. */
  tell(agentId: string, hash: string): Promise<boolean> {
    return this.step(async () => {
      const record = await this.read(agentId);
      if (!record) return false;
      const changed = this.sure(record, this.seen(agentId)) !== hash;
      if (changed || record.offered !== undefined) await this.deps.write(agentId, { hash, at: this.now(), ...(record.told ? { told: true } : {}) });
      this.drop(agentId);
      return changed;
    });
  }
  /**
   * A session opened that takes no system prompt (an ACP agent), so its instructions are a tool. 2026-12-24, a user's
   * report: an agent that never called it worked for days with Follow-up's tools and none of the instructions. Its
   * next tool result carries them (`take`), once for the agent: the conversation keeps them across a reopen or reload.
   */
  carry(agentId: string, text: string, hash: string): Promise<void> {
    return this.step(async () => { if (!this.stopped && !(await this.read(agentId))?.told) this.owed.set(agentId, { text, hash }); });
  }
  /**
   * The text this agent still has to get, null when it has it. Recorded as told in the same step, so one call says it.
   * `read`: the agent just read the text with this hash itself, so that one counts as said even when nothing was owed.
   */
  take(agentId: string, read?: string): Promise<string | null> {
    return this.step(async () => {
      const owed = this.owed.get(agentId);
      if (!owed) {
        const record = read === undefined ? null : await this.read(agentId);
        if (record?.told && record.hash !== read) await this.deps.write(agentId, { hash: read!, at: this.now(), told: true });
        return null;
      }
      this.owed.delete(agentId);
      await this.deps.write(agentId, { hash: owed.hash, at: this.now(), told: true }).catch(() => undefined);
      return owed.text;
    });
  }
  private launched(agentId: string): Promise<void> {
    return this.step(async () => {
      const hash = this.held.get(agentId);
      if (hash === undefined) return;
      if ((await this.read(agentId))?.offered === hash) await this.deps.write(agentId, { hash, at: this.now() });
      this.drop(agentId);
    }).catch(() => undefined);
  }
  /** The agent closed: nothing is left to see. What it is still owed stays, since a reopen's close can come after its open. */
  forget(agentId: string, archived = false): void { this.drop(agentId); if (archived) this.owed.delete(agentId); }
  stop(): void { this.stopped = true; this.held.clear(); this.opening.clear(); this.owed.clear(); this.unwatch(); }
}
