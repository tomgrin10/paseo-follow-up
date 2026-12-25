import test from "node:test";
import assert from "node:assert/strict";
import { TURN_END_SUPERSEDED, TurnEnd, turnEndDelivery } from "../server/turn-end";
import { envelopeRank, envelopeText } from "../shared/queue";

// a-dropped-check-leaves-the-newer-turn-its-own (invariant 247): a turn-end check whose agent started a newer turn first
// is dropped because "that turn's own end is checked instead". So that turn's end must be checked.

const work = (text: string, messageId?: string) => [{ type: "user_message", text, ...(messageId ? { messageId } : {}) }, { type: "tool_call", name: "Edit", callId: `c-${text}`, status: "completed", detail: { type: "edit", filePath: "/fixture/a.ts" } }];
function agent(joined?: (ids: readonly string[]) => boolean) {
  const sent: string[] = [];
  const turnEnd = new TurnEnd({
    input: async () => ({ entry: { role: "main", workspaceId: "w1" }, syncedAt: null, needsYouAt: null, nudge: true, receipt: {} }) as never,
    saveReceipt: async () => undefined, send: async (_agent, _workspace, text) => { sent.push(text); }, ...(joined ? { joined } : {}),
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

test("a check the developer pasted under a rule of their own is their turn, and its end is checked", async () => {
  const queue = new Set(["env-1"]), joined = (ids: readonly string[]) => ids.some(id => queue.has(id));
  const pasted = (check: string) => envelopeText(["Explain this message, then update the README.", check]);
  const a = agent(joined);
  const check = (await a.turn("t1", work("Fix the example.", "m1")))!;
  assert.equal(await a.turn("t2", work(check, "env-0")), null, "the check's own reply");
  assert.ok(await a.turn("t3", work(pasted(check), "m3")), "the queue joined nothing into this one");
  const restarted = agent(joined);
  assert.ok(await restarted.turn("t3", work(pasted(check), "m3")), "nor after a restart");
  assert.equal(await agent(joined).turn("t4", work(pasted(check), "env-1")), null, "one the queue joined is the check's reply");
  const lost = agent(() => false); await lost.turn("t1", work("Fix the example.", "m1"));
  assert.equal(await lost.turn("t2", work(pasted(check), "m2")), null, "a check is owed a reply and the queue forgot which: never a loop");
  assert.equal(await agent(joined).turn("t5", work(pasted(check))), null, "a provider that gives no id: as before");
});
