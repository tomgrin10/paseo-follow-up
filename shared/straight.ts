// What goes to a line itself when the Assistant is still out after ten minutes (still-out-after-ten-minutes-it-goes-
// straight, docs/channels.md#straight): an agent's answer or open decisions, read back from the notice the Assistant would
// have had (shared/answer-report.ts, shared/decision-report.ts), and what the Assistant is told instead once it's back.
// Pure: the worker and the tests agree.
import { THREAD_MARK } from "./agent-text.mjs";
import { answerThere, noticeOrigin } from "./relay";

export type StraightAnswer = { name: string; agentId: string | null; ask: string; kind: "answered" | "unread" | "failed"; /** The agent's words, or why it couldn't be asked. */ text: string };
export type StraightDecision = { workspaceId: string; questionId: string; thread: string | null };

const ASKED = `${THREAD_MARK}They asked: `;
const AGENT = /^(.*?)(?: \(agent ([\w-]+)\))?(?: (answered):| (answered only in its own chat), and Follow-up couldn't read it there\.| couldn't be asked(?:: (.*)|\.))$/;

/** Follow-up's part and the agents' on `[thread] ` lines end at the first empty line; what to do with it follows. */
const cut = (text: string) => { const at = text.indexOf("\n\n"); return at < 0 ? text.length : at; };

/** The answer a notice carries; null for any other text. */
export function straightAnswer(text: string): StraightAnswer | null {
  const [, ask, first, ...rest] = text.slice(0, cut(text)).split("\n");
  if (!noticeOrigin(text) || !ask?.startsWith(ASKED) || !first?.startsWith(THREAD_MARK)) return null;
  const m = AGENT.exec(first.slice(THREAD_MARK.length));
  if (!m) return null;
  const kind = m[3] ? "answered" as const : m[4] ? "unread" as const : "failed" as const;
  return { name: m[1]!, agentId: m[2] ?? null, ask: ask.slice(ASKED.length), kind, text: kind === "answered" ? rest.map(l => l.slice(THREAD_MARK.length)).join("\n") : m[5] ?? "" };
}

/** The decisions a notice asks the Assistant to put, each with its thread. From Follow-up's own lines only: an agent's all carry the mark. */
export function straightDecisions(text: string): StraightDecision[] {
  const origin = noticeOrigin(text);
  if (!origin) return [];
  return text.slice(cut(text)).split("\n").flatMap(line => {
    const m = /^(?:Pass |thread (\d+\.\d+), )?decisions: (\[\{.*?\}\])/.exec(line);
    return m ? (JSON.parse(m[2]!) as { workspaceId: string; questionId: string }[]).map(d => ({ ...d, thread: m[1] ?? origin.thread ?? null })) : [];
  });
}

/** Whether a message to the Assistant has something that can go without it. */
export const goesStraight = (text: string): boolean => !!straightAnswer(text) || !!straightDecisions(text).length;

/** The same notice once it went out: what the developer already has, and that there's nothing to say again. */
export function straightNotice(text: string): string {
  const answer = straightAnswer(text), decisions = straightDecisions(text);
  if (!answer && !decisions.length) return text;
  const there = answerThere(noticeOrigin(text)), many = decisions.length > 1;
  return `${text.slice(0, cut(text))}\n\n${answer
    ? `This already went to the developer as it is, in that conversation, because you couldn't answer. Don't send it again or sum it up. Write ${there} only if something in it is wrong or they'd misread it; otherwise write nothing.`
    : `What was still open of this already went to the developer with a button per option, in that conversation, because you couldn't answer. Don't send ${many ? "them" : "it"} again; write nothing now. A press is recorded and reaches the agent by itself. When they answer in words, record it with answer_question: that workspaceId and questionId, and choice, their option's letter, or "other" with their words.`}`;
}
