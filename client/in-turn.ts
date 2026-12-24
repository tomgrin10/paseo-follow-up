/**
 * Checks that start by themselves: `later` runs a box's check `ms` after its text last changed, each box on its own
 * clock, and the checks go one after the other. A box typed in again while its check waits its turn is checked once,
 * when its own clock runs out.
 */
export function inTurn<K extends string>(check: (box: K) => Promise<void>, ms: number) {
  const timers = new Map<K, ReturnType<typeof setTimeout>>();
  let turn: Promise<void> = Promise.resolve();
  const hold = (box: K) => { clearTimeout(timers.get(box)); timers.delete(box); };
  const now = (box: K) => {
    hold(box);
    turn = turn.then(() => timers.has(box) ? undefined : check(box)).catch(() => undefined);
  };
  return {
    now,
    later(box: K, ready: boolean) { hold(box); if (ready) timers.set(box, setTimeout(() => now(box), ms)); },
    stop() { for (const box of [...timers.keys()]) hold(box); },
  };
}

/** Fewer characters than this at once is someone typing, or a word completed by a keyboard. */
const PASTE_FROM = 12;
/** Whether a box's new text came from a paste: many characters arrived at once. Typed text waits for Enter or a button, so a pause never sends half of it. */
export function pasted(before: string, after: string): boolean {
  const most = Math.min(before.length, after.length);
  let start = 0; while (start < most && before[start] === after[start]) start++;
  let end = 0; while (end < most - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  return after.slice(start, after.length - end).trim().length >= PASTE_FROM;
}
