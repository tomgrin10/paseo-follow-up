import { afterFirstPaint } from "../shared/first-paint";

/**
 * the-clock-comes-from-real-use (invariant 885.1). The developer's zone decides when the morning brief, an agent's
 * "tonight" and the weekly archive review run, so it is reported when a person uses the app, never because the app
 * opened: 2026-12-24 a test browser on a UTC server opened Paseo, pressed nothing, and moved the developer's clock.
 */

/** Presses closer together than this read the device's zone once: typing costs a comparison per key. */
export const CLOCK_CHECK_MS = 60_000;
/**
 * An unchanged zone goes again on a press this long after the last accepted report: another device, or a check that
 * clicks on a UTC server, may have set its own since, and the device in use wins back within the hour.
 */
export const CLOCK_AGAIN_MS = 3_600_000;
/** The waits before a failed report goes again (the host may be unreachable for a while); then the next press starts over. */
export const CLOCK_RETRY_MS = [5_000, 30_000, 120_000, 600_000] as const;

type Deps = {
  send: (timeZone: string) => Promise<{ ok: boolean }>;
  zone?: () => string | undefined; now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown; clearTimeout?: (id: unknown) => void;
};
const deviceZone = (): string | undefined => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; } };

/** `use`: call it on every press. It sends the zone when it changed, or when the last accepted report is over an hour old. */
export function clockReport({ send, zone = deviceZone, now = Date.now, setTimeout: later = (fn, ms) => setTimeout(fn, ms), clearTimeout: drop = id => clearTimeout(id as never) }: Deps): { use(): void; stop(): void } {
  let accepted: { zone: string; at: number } | null = null;
  let refused: string | null = null; // a name the worker doesn't know: never sent again
  let checkedAt = -Infinity, busy = false, stopped = false, timer: unknown = null;
  const run = (attempt: number, ms: number) => { timer = later(() => { timer = null; report(attempt); }, ms); };
  const report = (attempt: number) => {
    const at = zone();
    const fresh = accepted !== null && accepted.zone === at && Math.abs(now() - accepted.at) <= CLOCK_AGAIN_MS;
    if (!at || at === refused || fresh) { busy = false; return; }
    send(at).then(r => { if (r.ok) accepted = { zone: at, at: now() }; else refused = at; busy = false; }, () => {
      const wait = CLOCK_RETRY_MS[attempt];
      if (stopped || wait === undefined) { busy = false; return; }
      run(attempt + 1, wait);
    });
  };
  return {
    use() {
      if (busy || stopped || Math.abs(now() - checkedAt) < CLOCK_CHECK_MS) return;
      checkedAt = now(); busy = true;
      run(0, 0); // after the press, not inside it
    },
    stop() { stopped = true; if (timer !== null) drop(timer); timer = null; },
  };
}

/**
 * The phone app: there is no page to hear a press on, and a plugin is told only of touches on its own screens, so a
 * developer who only chats would never count. The app being in front is the use: on a phone a person put it there. An
 * app the system started in the background says nothing until it comes to the front, and the check at start waits for
 * the first frame (a-phone-open-paints-first).
 */
export function onForeground(use: () => void, visible: () => boolean, onChange: (changed: () => void) => () => void, painted = afterFirstPaint): () => void {
  const check = () => { if (visible()) use(); };
  const offStart = painted(check), offChange = onChange(check);
  return () => { offStart(); offChange(); };
}

type Page = { addEventListener?(type: string, fn: (e: { isTrusted?: boolean }) => void, options: object): void; removeEventListener?(type: string, fn: (e: { isTrusted?: boolean }) => void, options: object): void };
/** Web and desktop: a press or a key anywhere in Paseo. One a page's script made (`isTrusted` false) isn't a person. */
export function onDomUse(use: () => void, page: Page = globalThis as Page): () => void {
  if (typeof page.addEventListener !== "function") return () => undefined;
  const listener = (e: { isTrusted?: boolean }) => { if (e.isTrusted !== false) use(); };
  const options = { capture: true, passive: true };
  for (const type of ["pointerdown", "keydown"]) page.addEventListener(type, listener, options);
  return () => { for (const type of ["pointerdown", "keydown"]) page.removeEventListener?.(type, listener, options); };
}
