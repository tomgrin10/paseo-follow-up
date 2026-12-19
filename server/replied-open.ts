import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { turnCalls } from "../shared/turn-checks.mjs";

/**
 * Invariant 280 (a-card-never-says-answered-while-its-question-is-open), the forget case: the developer wrote free text
 * while the agent's card linked open questions, and the words picked nothing. Only the agent can tell whether they
 * answered, so this turn's end check names what is still open ("Q7 is still open: if their message answered it, call
 * record_answer."). The note lives in `hook-state/replied-<agent>.json` ({ at, ids }) for the Stop hook, and the worker
 * keeps it current: an id leaves as soon as its question is answered or closed (`prune`, on every state write), and the
 * file goes once none is left. Ordinary turns write nothing and read one missing file.
 */
export const REPLIED_SLACK_MS = 30_000;
type Q = { id: string; answer?: unknown; closed?: unknown };
const isOpen = (q: Q | undefined) => !!q && !q.answer && !q.closed;
/** "card": the agent's own open card without stored questions (record_answer id "card"); the inbox clears it when the card settles. */
const stillApplies = (id: string, byId: Map<string, Q>) => id === "card" || isOpen(byId.get(id));
/** A call to record_answer in a turn's items (any spelling: native follow_record_answer, the bridge). */
export const RECORD_ANSWER = /record_answer/;

/** The note's ids that still apply to this turn: written at or after its start (less the slack), still open, not recorded in it. */
/**
 * `cardAsks`: whether the agent's live card still takes record_answer "card" (`cardHoldsRow`, the rule `Inbox.recordReply`
 * and the note itself use; no-record-answer-loop, invariant 432). A card that went done, fell back or settled has nothing
 * to record, so "card" never asks the agent for a call that would be refused.
 */
export function stillOpenAfterReply(note: { at: number; ids: string[] } | null, startedAt: number | null, questions: readonly Q[], items: readonly unknown[] | null = null, cardAsks = true): string[] {
  if (!note || !Array.isArray(note.ids) || typeof note.at !== "number") return [];
  if (startedAt !== null && note.at < startedAt - REPLIED_SLACK_MS) return [];
  if (turnCalls(items).some((c: unknown) => RECORD_ANSWER.test(String((c as { name?: unknown }).name ?? "")))) return [];
  const byId = new Map(questions.map(q => [q.id, q]));
  return note.ids.filter(id => stillApplies(id, byId) && (id !== "card" || cardAsks));
}

/**
 * One note per agent, kept the same way under two names:
 * - `replied`: the developer's free text this turn left the card's asks open (the turn-end event path and the
 *   needs_you nudge's stale-card rule read it).
 * - `asks` (issue #928, invariant 995): the card's open asks, written when the card opens and gone once they settle.
 *   The UserPromptSubmit hook reads it to name the open ask at the turn's start, so the Stop hook never has to.
 */
export class RepliedOpen {
  private notes = new Map<string, { at: number; ids: string[] }>();
  constructor(private directory: string, private now: () => number = Date.now, private name: "replied" | "asks" = "replied") {}
  private path(agentId: string) { return join(this.directory, "hook-state", `${this.name}-${agentId}.json`); }
  get(agentId: string): { at: number; ids: string[] } | null { return this.notes.get(agentId) ?? null; }

  /** Keep the open ones of `ids` for this agent's turn end; none clears the note. */
  async note(agentId: string, ids: string[], questions: readonly Q[], at = this.now()): Promise<void> {
    if (!/^[\w-]+$/.test(agentId)) return;
    const byId = new Map(questions.map(q => [q.id, q]));
    const open = ids.filter(id => stillApplies(id, byId));
    if (!open.length) {
      // An asks note can outlive the worker that wrote it (a reload), so its clear always removes the file.
      if (!this.notes.delete(agentId) && this.name !== "asks") return;
      await rm(this.path(agentId), { force: true });
      return;
    }
    this.notes.set(agentId, { at, ids: open });
    await mkdir(join(this.directory, "hook-state"), { recursive: true });
    await writeFile(this.path(agentId), JSON.stringify({ at, ids: open }), { mode: 0o600 });
  }

  /** A state write: drop ids whose questions settled. Costs nothing while no note is kept (the usual case). */
  async prune(workspaces: readonly { mainAgentId?: string | null; questions: readonly Q[] }[]): Promise<void> {
    for (const [agentId, n] of [...this.notes]) {
      const questions = workspaces.find(w => w.mainAgentId === agentId)?.questions ?? [];
      const byId = new Map(questions.map(q => [q.id, q]));
      if (n.ids.every(id => stillApplies(id, byId))) continue;
      await this.note(agentId, n.ids, questions, n.at);
    }
  }
}
