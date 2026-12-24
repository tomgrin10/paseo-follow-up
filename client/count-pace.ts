import { gestureNow } from "./gesture-clock";
import { subscribePendingAnswers } from "./pending-answers";
import { subscribePendingPatches } from "./pending-patches";
import { subscribePendingRemovals } from "./pending-removals";

/**
 * The sidebar's count wakes once per burst (invariant `the-sidebar-count-wakes-once-per-burst`). It is one number, always
 * mounted, and reading it builds Home's whole model, about 20 ms on a big install: a dropped frame for each change of a
 * burst. The first change after a quiet moment wakes it at once; the ones that follow share one wake COUNT_PACE_MS
 * after the last wake. What the developer just did never waits (`countNow`). Only the waking is paced: whoever renders reads
 * the stores as they are, so the number is never built from held data and an open Home still shares its model.
 */
export const COUNT_PACE_MS = 250;
type Listener = () => void;
const waiting = new Set<Listener>();
let last = -Infinity, open = false, timer: ReturnType<typeof setTimeout> | null = null;

/** Wakes whoever waits, now: a click's own change, or the burst's end. */
export function countNow(): void {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!waiting.size) return;
  last = gestureNow();
  const due = [...waiting]; waiting.clear();
  for (const l of due) l();
}
function wake(l: Listener): void {
  const left = last + COUNT_PACE_MS - gestureNow();
  // One change reaches a reader through several listeners: all of them wake with the first.
  if (open || (left <= 0 && !timer)) {
    if (!open) { open = true; last = gestureNow(); queueMicrotask(() => { open = false; }); }
    l(); return;
  }
  waiting.add(l);
  timer ??= setTimeout(countNow, Math.max(0, left));
}

type Subscribe = (listener: Listener) => () => void;
const paced = new WeakMap<Subscribe, Subscribe>();
/** `subscribe`, paced. The same function for the same store, as useSyncExternalStore wants. */
export function pacedSubscribe(subscribe: Subscribe): Subscribe {
  let p = paced.get(subscribe);
  if (!p) paced.set(subscribe, p = listener => {
    const woken = () => wake(listener);
    // The stores that draw a click subscribed before this did, so they have moved when it wakes the count.
    const offs = [subscribe(woken), subscribePendingAnswers(countNow), subscribePendingPatches(countNow), subscribePendingRemovals(countNow)];
    return () => { waiting.delete(listener); for (const off of offs) off(); };
  });
  return p;
}
