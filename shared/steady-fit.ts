/**
 * a-fit-never-flips: a measured fit whose result changes the room it measured settles. A rail that folds a chip into
 * "+N" grows by the count's room, so the room it measures next is wider, the chip fits again, "+N" goes, the rail
 * shrinks and the chip no longer fits: drawn as a row flipping between two layouts several times a second
 * (2026-12-20, a pinned row's PR chip and its "+1" on Home).
 *
 * The latch remembers, for one `at` (what the fit is measured against that the decision can't change: the row's width,
 * the chips), what each decision's own drawing asked for. When the decision just asked for leads straight back to the
 * one drawn now, the two feed each other: the latch keeps `safer` of the two (for a rail, the folded one: its chips
 * are whole) and holds it until `at` changes. Any other change goes through at once.
 */
export type FitLatch = { at: string | null; wants: Map<string, string> };

export const fitLatch = (): FitLatch => ({ at: null, wants: new Map() });

export function settleFit(latch: FitLatch, at: string, drawn: string, asked: string, safer: (a: string, b: string) => string): string {
  if (latch.at !== at) { latch.at = at; latch.wants.clear(); }
  latch.wants.set(drawn, asked);
  if (asked === drawn) return drawn;
  if (latch.wants.get(asked) === drawn) return safer(drawn, asked);
  return asked;
}

/** A rail's folded set as a key ("0,2"); the safer of two is the one that folds more (its chips are whole). */
export const foldsMore = (a: string, b: string): string => {
  const n = (k: string) => k ? k.split(",").length : 0;
  return n(b) > n(a) ? b : a;
};
