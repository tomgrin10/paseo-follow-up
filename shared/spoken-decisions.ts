import { z } from "zod";
import type { Brief } from "./brief";
import { isOutsideId } from "./outside-run";
import { assistantAsks, type State } from "./model";
import { deferredNow, isOpen, runsNow, type Question } from "./questions";
import { lazySchema } from "./lazy-schema";

/**
 * Which asks can be answered aloud (docs/needs-you.md#deciding-by-voice, `a-spoken-answer-allows-nothing`).
 *
 * `voice`: read out and answered in one step; the answer only goes to the agent that asked. `assistant`: named, and the
 * words go to the Assistant. `computer`: only the developer's own hands do it (a command, a key, a permission).
 *
 * It says yes only to what it knows: an ask with anything else on it (a plan, an action, a text to send, a step on a pull
 * request, a field nobody thought of here) isn't `voice`.
 */
export type SpokenWay = "voice" | "assistant" | "computer";

/** Every field of a question, and what it means for an answer by voice. A new field doesn't compile until it says so. */
const QUESTION_FIELDS: Record<keyof Question, "plain" | "never" | "looked-at"> = {
  id: "plain", title: "plain", question: "plain", recommend: "plain", big: "plain", background: "plain", links: "plain", prKey: "plain", taskId: "plain", taskRevision: "plain", askedBy: "plain", askedAt: "plain",
  mode: "plain", via: "plain", quiet: "plain", follows: "plain", used: "plain", spoken: "plain", ran: "plain",
  options: "looked-at", answer: "looked-at", closed: "looked-at", later: "looked-at", need: "looked-at", command: "looked-at", running: "looked-at",
  text: "never", awaits: "never", plans: "never", acts: "never", together: "never", outside: "never",
};
const NEVER = (Object.keys(QUESTION_FIELDS) as (keyof Question)[]).filter(k => QUESTION_FIELDS[k] === "never");
/** What an option may carry. `starts`, `sends` and `always` do something. */
const OPTION_FIELDS = ["letter", "label", "consequence"];
const plainOptions = (options: readonly object[]) => options.every(o => Object.entries(o).every(([k, v]) => v === undefined || OPTION_FIELDS.includes(k)));

export function spokenWay(of: { kind: "question"; q: Question; now: number } | { kind: "ask"; b: Brief }): SpokenWay {
  if (of.kind === "ask") {
    const { b } = of;
    if (b.kind === "action" || b.command || runsNow(b)) return "computer";
    // One it links is answered as that question, and of several nobody could say which one the words are about.
    return b.source === "agent" && (b.kind === "decision" || b.kind === "review") && !b.questionIds.length && b.decisions.length <= 1 && !b.text && !b.mono && !b.full && plainOptions(b.decisions[0]?.options ?? []) ? "voice" : "assistant";
  }
  const { q, now } = of;
  if (q.need === "action" || q.command || q.running) return "computer";
  const known = Object.entries(q).every(([k, v]) => v === undefined || v === null || k in QUESTION_FIELDS);
  return known && isOpen(q) && !deferredNow(q, now) && !isOutsideId(q.id) && !NEVER.some(k => q[k] !== undefined && q[k] !== null) && plainOptions(q.options) ? "voice" : "assistant";
}
export const assistantAsksOf = (state: Pick<State, "assistant">, now: number): Question[] => assistantAsks(state, now);

const short = lazySchema(() => z.string().max(2_000));
export const spokenDecisionSchema = lazySchema(() => z.object({
  way: z.enum(["voice", "assistant", "computer"]), title: z.string(), /** Null: it isn't known. */ at: z.string().nullable(),
  /** Who asks: the voice plugin knows its project, and leaves out what the developer left out there. */ agentId: z.string().nullable(), agent: z.string().nullable(), workspace: z.string().nullable(),
  /** Only with `voice`. `mark` changes with anything in it. */
  ask: z.object({ ref: z.string(), mark: z.string(), title: z.string(), question: z.string(), options: z.array(z.object({ letter: z.string(), label: z.string(), consequence: z.string().optional() })), recommend: z.string().nullable(), background: z.string().nullable(), links: z.number() }).optional(),
}));
export type Decision = z.infer<typeof spokenDecisionSchema>;
export const spokenAnswerSchema = lazySchema(() => z.strictObject({ v: z.literal(1), /** The voice plugin's number for this answer: the same one again records nothing new. */ receipt: z.string().regex(/^[\w-]{16,80}$/),
  ref: short, mark: z.string().max(64), /** A letter, `later`, or "" for own words. */ pick: z.string().regex(/^(?:[A-Z]|later|)$/), words: short }));
export type SpokenAnswer = z.infer<typeof spokenAnswerSchema>;
/** Everything but `recorded` recorded nothing. `again`: it was recorded before. `until`: it waits until then instead, and nothing went to the agent. */
export const spokenResultSchema = lazySchema(() => z.object({ result: z.enum(["recorded", "gone", "changed", "not-by-voice", "not-vouched", "other-content", "no-such-pick", "no-later"]), again: z.boolean().optional(), until: z.string().optional() }));
export type SpokenResult = z.infer<typeof spokenResultSchema>;
