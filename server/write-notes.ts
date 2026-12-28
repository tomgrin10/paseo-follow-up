import { AsyncLocalStorage } from "node:async_hooks";
import { changedValues, type Changed } from "../shared/plan-change";

/**
 * a-setting-that-starts-something-takes-a-press: the reply to a setting changed at once says what was set before, so the
 * developer can have it put back. That value comes from the write itself, never from a read before it: each settings
 * store notes what it replaced, in the turn of its own queue where it replaces it.
 */
type Write = { was: unknown; is: unknown };
const writes = new AsyncLocalStorage<Write[]>();
/** Right as a store takes the new value. Nobody listens to any other write, so this costs nothing there. */
export function noteWrite(was: unknown, is: unknown): void { writes.getStore()?.push({ was, is }); }
/** What a tick saves while a setting is changed isn't that setting's. */
export function unnotedWrites<T>(work: () => T): T { return writes.exit(work); }
/** When something happened, which a store keeps beside a setting: a moment, never a time of day someone set ("07:00"). */
const moment = (v: unknown) => v === null || typeof v === "number" || typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v);
/** What `work` changed, and its answer. */
export async function capturedWrites<T>(work: () => Promise<T>): Promise<{ out: T; changed: Changed[] }> {
  const seen: Write[] = [], out = await writes.run(seen, work);
  return { out, changed: seen.flatMap(w => changedValues(w.was, w.is)).filter(c => !(/(^|\.)(rev|revision|status)$/.test(c.at) || /At$/.test(c.at) && moment(c.before) && moment(c.after))) };
}
