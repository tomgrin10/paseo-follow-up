// What the Assistant gets when agents need the developer to decide something they asked for on a line
// (decisions-go-through-the-assistant, docs/channels.md#decisions). The Assistant puts it to them in its own words.
// Pure: the worker and the tests agree.
import { THREAD_MARK } from "./agent-text.mjs";
import { LINES } from "./channel";
import type { ChannelId } from "./channel-id";
import { clipText } from "./clip-text";
import { answerThere, noticeHead, threadLine } from "./relay";

export type ReportedDecision = {
  /** The question, its workspace and the agent that asked. */
  id: string; workspaceId: string; name: string; agentId: string;
  /** Slack's thread the developer asked in; null on Telegram. */
  thread: string | null;
  /** The workspace in the Paseo app. */
  link: string | null;
  title: string; question: string;
  options: readonly { letter: string; label: string; consequence?: string }[];
  recommend: string | null;
  /** The PRs and pages it names or links. */
  links: readonly { label: string; url: string }[];
  /** The cards it points at. */
  cards: readonly { id: string; title: string }[];
  /** It comes with a text to send or paste. */
  hasText: boolean;
};

/** As telegram_send and slack_send take them (SENT_DECISIONS_MAX in shared/contracts.ts). */
const SENT_MAX = 5;

const oneLine = (text: string, max: number) => clipText(text.replace(/\s+/g, " ").trim(), max);

/**
 * One notice for every open decision of one line. What an agent wrote goes on `[thread] ` lines (invariant 1282), so
 * nothing in it reads as the developer's words; the line that names a question and its thread is Follow-up's own.
 */
export function decisionReport({ line, items }: { line: ChannelId; items: readonly ReportedDecision[] }): string {
  const threads = [...new Set(items.map(i => i.thread))], one = threads.length === 1 ? threads[0]! : null;
  const origin = { channel: line, ...(one ? { thread: one } : {}) };
  const many = items.length > 1, buttons = (of: readonly ReportedDecision[]) => `decisions: ${JSON.stringify(of.map(i => ({ workspaceId: i.workspaceId, questionId: i.id })))}`;
  return [
    noticeHead("decision", origin),
    ...items.flatMap(i => [threadLine(i.id, i.thread), ...[
      `${oneLine(i.name, 120)} (workspace ${i.workspaceId}, agent ${i.agentId}): ${oneLine(i.title, 300)}`,
      ...i.question.trim().split(LINES),
      ...i.options.map(o => `${o.letter}. ${oneLine(o.label, 200)}${o.consequence?.trim() ? `: ${oneLine(o.consequence, 600)}` : ""}${o.letter === i.recommend ? " (Recommended)" : ""}`),
      ...i.links.map(l => `${oneLine(l.label, 200)}: ${l.url}`),
      ...i.cards.map(c => `Card ${c.id}: ${oneLine(c.title, 200)}`),
      ...(i.hasText ? ["It comes with a text to send or paste, which goes just before your message by itself."] : []),
      ...(i.link ? [`In Paseo: ${i.link}`] : []),
    ].map(l => THREAD_MARK + l)]),
    "",
    `Put ${many ? "these" : "this"} to the developer in your own words, ${answerThere(origin)}${!one && threads.some(Boolean) ? ", each in its own thread" : ""}: what there is to decide, what it means for what they asked, and the options with their letters. Don't decide for them.`,
    ...(threads.length > 1
      ? ["Pass each message its decisions, and Follow-up puts a button per option under it:", ...threads.map(t => `${t ? `thread ${t}, ` : ""}${buttons(items.filter(i => i.thread === t))}`)]
      : [`Pass ${buttons(items)}, and Follow-up puts a button per option under your message.`]),
    ...(items.length > SENT_MAX ? [`One message takes ${SENT_MAX} at most.`] : []),
    "A press is recorded and reaches the agent by itself. When they answer in words, record it with answer_question: that workspaceId and questionId, and choice, their option's letter, or \"other\" with their words.",
  ].join("\n");
}
