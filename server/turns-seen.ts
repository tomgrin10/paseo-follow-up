/**
 * Whether an agent is in a turn, from its turn events alone (index.server.ts). Paseo can tell a quick turn's end before
 * its start, and several quick turns' events mixed (2026-12-24: three that failed at once left an agent looking busy for
 * good), so the ends told are remembered by id: a start told after its own end opens nothing.
 */
type Seen = { open: boolean; running: string | null; ended: string[] };
const ENDED_KEPT = 50;

export class TurnsSeen {
  private readonly of = new Map<string, Seen>();
  /** A turn seen since this worker started. */
  known(agent: string): boolean { return this.of.has(agent); }
  open(agent: string): boolean { return !!this.of.get(agent)?.open; }
  /** In a turn whose id is known. */
  running(agent: string): boolean { return !!this.of.get(agent)?.running; }
  started(agent: string, turn: string | null): void {
    const s = this.get(agent);
    if (turn && s.ended.includes(turn)) return;
    s.open = true;
    if (turn) s.running = turn;
  }
  /** True when a newer turn already took this one's place. */
  ended(agent: string, turn: string | null): boolean {
    const s = this.get(agent), replaced = !!turn && !!s.running && s.running !== turn;
    if (turn) s.ended = [...s.ended, turn].slice(-ENDED_KEPT);
    if (!replaced) { s.open = false; s.running = null; }
    return replaced;
  }
  forget(agent: string): void { this.of.delete(agent); }
  private get(agent: string): Seen {
    let s = this.of.get(agent);
    if (!s) this.of.set(agent, s = { open: false, running: null, ended: [] });
    return s;
  }
}

/**
 * The Assistant, and the turn it is in, for the messages it still owes (server/line-owed.ts). A turn from before this worker
 * started is known only from Paseo's list, without when it began. Right after a start that list isn't read yet, and "not
 * listed" would read as "in no turn": the message it works on would be said to wait, and one due again sent into that turn.
 * A read that fails (Paseo can't be reached) is "not known": as in a turn that began nobody knows when, so nothing is decided
 * on it, and what else has to be said still is. The next look reads again.
 */
export const assistantTurn = (o: {
  id: () => Promise<string | null>; seen: () => TurnsSeen; startedAt: (agent: string) => number | undefined;
  list: () => { cached(id: string): { status: string } | undefined; recent(): Promise<unknown> };
}, unread = false) => ({
  agent: async (): Promise<string | null> => {
    const id = await o.id();
    unread = !!id && !o.seen().known(id) && !o.list().cached(id) && await o.list().recent().then(() => false, () => true);
    return id;
  },
  turn: (id: string): { at: number | null } | null =>
    o.seen().open(id) ? { at: o.startedAt(id) ?? null } : !o.seen().known(id) && (unread || o.list().cached(id)?.status === "running") ? { at: null } : null,
});
