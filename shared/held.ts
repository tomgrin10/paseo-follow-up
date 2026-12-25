import { resetLabel } from "./usage";

/** Work that waits for room: why, and until when. */
export type HeldWords = { why: string; until: string; /** No reset is known: `until` is only when it is asked again. */ retry?: boolean | null };

/**
 * A held job's words, whole: the one place that writes them (held-is-not-failed). Without a time zone
 * the time is in the reader's own (the app); the worker passes the developer's.
 */
export const heldLine = (h: HeldWords, now: number, timeZone?: string) =>
  `${h.why} ${h.retry ? "No reset time is known; Follow-up checks again" : "It continues"} at about ${resetLabel(h.until, now, timeZone)}.`;
