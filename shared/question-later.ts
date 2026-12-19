import { snoozeUntil, resolveUntil } from "./inbox";

/**
 * A deferred question comes back (parked-names-its-wake, shared/parked.ts): an answer that only says "later" keeps the
 * question open and out of Needs you until the time it names, then it returns once by itself.
 */

/** An answer that is only a deferral, with an optional time after it. With no time it lasts until tomorrow 09:00. */
const DEFERRAL = /^\s*(?:later|not now|not yet|ask (?:me )?(?:again )?later|remind me(?: later)?|(?:let me|i'?ll) (?:think|decide|get back)(?: about it| on it| to you)?(?: later)?|defer(?:red)?|snooze)\b[\s,.:;!-]*(.*?)[\s.!]*$/i;
const NEXT_WEEK = /^(?:next week|in a week)$/i;
const IN_HOURS = /^in (\d{1,2}|an?|one|two|three) ?h(?:ours?|rs?)?$/i;
const WORD_HOURS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3 };

/**
 * When a deferral answer brings its question back, or null when the words are a real answer. Only an answer that is
 * nothing but a deferral, optionally with a time ("later", "not now", "later tomorrow", "later tonight", "later in 2
 * hours", "later next week", an ISO time) counts; "later, use option B" is an answer.
 */
export function deferralUntil(text: string | null | undefined, now: number, timeZone?: string | null): string | null {
  const m = DEFERRAL.exec(text ?? "");
  if (!m) return null;
  const rest = (m[1] ?? "").trim().replace(/^(?:until|till|at)\s+/i, "");
  const at = new Date(now);
  if (!rest || /^(?:please|thanks|thank you)$/i.test(rest)) return snoozeUntil("tomorrow", at, timeZone);
  if (NEXT_WEEK.test(rest)) return new Date(Date.parse(snoozeUntil("tomorrow", at, timeZone)) + 6 * 86_400_000).toISOString();
  const h = IN_HOURS.exec(rest);
  if (h) return new Date(now + (WORD_HOURS[h[1]!.toLowerCase()] ?? Number(h[1])) * 3_600_000).toISOString();
  const until = resolveUntil(rest, at, timeZone);
  // A wake word that never comes for a question (next-event, a PR) is a day: a deferred question always returns.
  if (!until || until === "next-event" || until.startsWith("pr:")) return /^(?:next[- ]event)$/i.test(rest) ? snoozeUntil("tomorrow", at, timeZone) : null;
  return Date.parse(until) > now ? until : null;
}

export { deferredNow } from "./questions";
