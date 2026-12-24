/**
 * Dates and names through formatters that are kept (invariant `a-formatter-is-built-once`). `toLocaleTimeString` and
 * its siblings build a new formatter on every call, about 0.1 ms each: Home's rows write a clock per scheduled task, so
 * a big install spent a seventh of Follow-up's time on them while scrolling. The text is the same as theirs.
 */
type Locales = string | string[] | undefined;
type Kept = { format: Intl.DateTimeFormat; until: number };
const dates = new Map<string, Kept>();
const names = new Map<string, Intl.Collator>();
/** One with the device's own language or zone is built again after this, so a changed zone shows within a minute. */
const DEVICE_MS = 60_000;
const MAX_KEPT = 200;
let built = 0;
/** How many formatters were built (tests/kept-intl.test.ts). */
export const formattersBuilt = () => built;

/** `toLocaleDateString`, `toLocaleTimeString` and `toLocaleString` with the fields named in `options`. */
export function dateText(at: Date | number, locales: Locales, options: Intl.DateTimeFormatOptions): string {
  return Number.isFinite(+at) ? dateFormat(locales, options).format(at) : "Invalid Date";
}

/** The kept `Intl.DateTimeFormat` itself, for `formatToParts`. */
export function dateFormat(locales: Locales, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locales ?? ""}|${JSON.stringify(options)}`, now = Date.now();
  let kept = dates.get(key);
  // `now` before the start: the clock stepped back (invariant 309).
  if (!kept || now >= kept.until || now < kept.until - DEVICE_MS) {
    if (dates.size >= MAX_KEPT) dates.clear();
    built++; dates.set(key, kept = { format: new Intl.DateTimeFormat(locales, options), until: now + DEVICE_MS });
  }
  return kept.format;
}

/** `a.localeCompare(b, locales, options)`, for sorts. */
export function compareText(a: string, b: string, locales: Locales, options: Intl.CollatorOptions): number {
  const key = `${locales ?? ""}|${JSON.stringify(options)}`;
  let kept = names.get(key);
  if (!kept) { built++; names.set(key, kept = new Intl.Collator(locales, options)); }
  return kept.compare(a, b);
}
