/**
 * a-stopped-prompt-is-not-a-failed-turn. A provider can stop a prompt before it looked at it, because another message
 * took its place. Claude reports that as an error, and it always lands on the turn that runs next, which goes on fine:
 * "prompt_check: the turn was stopped before its prompt was checked". So it never says that a turn failed. What it
 * can mean is that an earlier message never ran, and only the timeline (or Follow-up's own record of its send) says so.
 */
export const promptNeverChecked = (message: unknown): boolean => typeof message === "string" && /the turn was stopped before its prompt was checked/i.test(message);
/** A turn end that only carries that error. */
export const endsOnStoppedPrompt = ({ kind, error }: { kind: string; error?: { message?: unknown } | null }): boolean => kind === "failed" && promptNeverChecked(error?.message);

/** The row's words, and its queue item's reason. */
export const STOPPED_REASON = "Stopped before it ran";
