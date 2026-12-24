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
