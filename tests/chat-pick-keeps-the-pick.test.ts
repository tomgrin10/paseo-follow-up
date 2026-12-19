import test from "node:test";
import assert from "node:assert/strict";
import { briefStep, pickBrief, sealedStep, shownBrief, type Brief, type NeedsYouCall } from "../shared/brief";
import { settledQuestionSchema } from "../shared/lite-list";

/**
 * Invariant 292 with 392: the developer put a pick in the agent's message box and sent it. The message settles the
 * question as that pick, but it also starts a turn, which seals the card's row (it is never re-appended), and the turn
 * ends with a newer card. So the old row is still stored open, and the chat reads how it ended from its question.
 * Once answered, that question reaches a lite list only in link form (`settledQuestions`). 2026-12-17, the put-in-chat
 * scene: the card read "You replied" with its age in the corner, not "You picked B · …" and "Answered <time>".
 */

const T0 = "2026-12-01T09:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();
const call: NeedsYouCall = { ask: "Pick whether declined cards retry", kind: "decision",
  decisions: [{ question: "Should charges that fail with card_declined retry?", options: [{ label: "Only network failures" }, { label: "Retry once after a day" }] }] };

/** The card, sealed by the developer's message, then replaced by the turn's own card: the row as the chat holds it. */
function sealedRow(): { row: Brief; live: Brief } {
  const row = briefStep(null, { type: "create", id: "brief:t1", turnId: "t1", content: pickBrief({ agent: call }), flagged: true, seq: 1, questionIds: ["Q1"], workspaceId: "w-acme" }, at(0)).brief!;
  const sent = sealedStep(row, { type: "message", text: "Follow-up answer Q1 (Declined cards): B — Retry once after a day" }, at(2), null);
  assert.equal(sent.sealed, row.id, "the developer's message seals the row (invariant 392)");
  const settled = sealedStep(sent.brief, { type: "questions", answers: { Q1: { choice: "B", words: null } } }, at(2), sent.sealed);
  assert.deepEqual(settled.appends, [], "a sealed row is never re-appended");
  const live = briefStep(settled.brief, { type: "create", id: "brief:t2", turnId: "t2", content: pickBrief({}), flagged: true, seq: 2, workspaceId: "w-acme" }, at(3)).brief!;
  return { row, live };
}

test("invariant 292: a pick sent from the message box keeps the pick on its sealed card, from the link-form question", () => {
  const { row, live } = sealedRow();
  const linkForm = settledQuestionSchema.parse({ id: "Q1", title: "Declined cards", options: [{ letter: "B", label: "Retry once after a day" }],
    answer: { choice: "B", by: "developer", at: at(2) }, closed: null });
  const shown = shownBrief(row, { brief: live }, [], [linkForm]).brief;
  assert.equal(shown.state, "answered");
  assert.equal(shown.outcome, "You picked B · Retry once after a day", "the pick, never \"You replied\" (that is the card's Reply)");
  assert.equal(shown.outcomeAt, at(2), "answered at the answer's time, so the corner reads Answered <time>");
});

test("invariant 292: the same card read from the whole question says the same", () => {
  const { row, live } = sealedRow();
  const whole = { id: "Q1", question: "Should charges that fail with card_declined retry?", options: [{ letter: "A", label: "Only network failures" }, { letter: "B", label: "Retry once after a day" }],
    answer: { choice: "B", at: at(2) }, closed: null };
  const shown = shownBrief(row, { brief: live }, [whole as never]).brief;
  assert.equal(shown.outcome, "You picked B · Retry once after a day");
  assert.equal(shown.outcomeAt, at(2));
});
