import test from "node:test";
import assert from "node:assert/strict";
import { TURN_END_SUPERSEDED, TurnEnd, turnEndDelivery } from "../server/turn-end";
import { envelopeRank, envelopeText } from "../shared/queue";

// a-dropped-check-leaves-the-newer-turn-its-own (invariant 247): a turn-end check whose agent started a newer turn first
// is dropped because "that turn's own end is checked instead". So that turn's end must be checked.

const work = (text: string) => [{ type: "user_message", text }, { type: "tool_call", name: "Edit", callId: `c-${text}`, status: "completed", detail: { type: "edit", filePath: "/fixture/a.ts" } }];
function agent() {
  const sent: string[] = [];
  const turnEnd = new TurnEnd({
    input: async () => ({ entry: { role: "main", workspaceId: "w1" }, syncedAt: null, needsYouAt: null, nudge: true, receipt: {} }) as never,
    saveReceipt: async () => undefined, send: async (_agent, _workspace, text) => { sent.push(text); },
  });
  const turn = async (id: string, items: unknown[] | null) => { turnEnd.turnStarted("a1", "acme-acp"); return turnEnd.turnEnded({ id: "a1", provider: "acme-acp", parentAgentId: null }, { kind: "completed" }, id, items); };
  return { sent, turn };
}

test("the developer writes before the check arrives: it is dropped, and the newer turn's end is checked", async () => {
  const a = agent();
  assert.ok(await a.turn("t1", work("Fix the example.")), "the first turn's end is checked");
  assert.deepEqual(turnEndDelivery({ turnId: "t1", latestTurn: "t2", running: true }), { cancel: TURN_END_SUPERSEDED });
  assert.ok(await a.turn("t2", work("And the other one.")), "so is the newer turn's");
  assert.equal(a.sent.length, 2);
});

test("the reply to a check that arrived is never checked, also when its items can't be read", async () => {
  for (const unread of [false, true]) {
    const a = agent(); await a.turn("t1", work("Fix the example."));
    assert.equal(await a.turn("t2", unread ? null : work(a.sent[0])), null);
    assert.ok(await a.turn("t3", work("Next.")), "the turn after it is");
  }
});

test("a check that arrived behind the developer's answer, in one message: its reply isn't checked, after a restart too", async () => {
  assert.ok(envelopeRank({ kind: "answer", priority: "now" }) < envelopeRank({ kind: "message", priority: "now" }), "the queue puts the answer first");
  for (const first of ["Follow-up answer Q3 (Retry policy): B \u2014 Fixed delay", "Also rename the example."]) {
    const a = agent(); await a.turn("t1", work("Fix the example."));
    const joined = work(envelopeText([first, a.sent[0]]));
    assert.equal(await a.turn("t2", joined), null, first);
    const restarted = agent();
    assert.equal(await restarted.turn("t2", joined), null, `${first} (a new worker, without the mark)`);
    assert.ok(await a.turn("t3", work("Next.")), "the turn after it is");
  }
});

test("words that only mention a check are the developer's turn, and its end is checked", async () => {
  const a = agent(); await a.turn("t1", work("Fix the example."));
  assert.ok(await a.turn("t2", work(`Why did I get "${a.sent[0]}"?`)));
});
