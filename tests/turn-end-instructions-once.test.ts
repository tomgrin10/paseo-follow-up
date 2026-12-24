import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { INSTRUCTIONS_LEAD, TurnEnd } from "../server/turn-end";
import { tempDir } from "./support/store-temp-dir";

// turn-end-instructions-come-once: a session that can have neither a system prompt nor the instructions tool gets its
// text in a turn-end message. Every plugin reload opens it again; the same text must not come again.

async function agent(t: TestContext) {
  const file = join(await tempDir(t, "turn-end-once-"), "message-a1.json");
  const sent: string[] = []; let turn = 0;
  const worker = () => new TurnEnd({
    input: async () => ({ entry: { role: "main", workspaceId: "w1" }, syncedAt: Date.now() + 60_000, needsYouAt: Date.now() + 60_000, nudge: true, receipt: {} }) as never,
    saveReceipt: async () => undefined, send: async (_agent, _workspace, text) => { sent.push(text); },
    given: () => readFile(file, "utf8").then(x => JSON.parse(x).hash as string, () => null), give: (_agent, hash) => writeFile(file, JSON.stringify({ hash })),
  });
  let live = worker();
  const end = async (text = "What does this repo do?") => { live.turnStarted("a1", "acme-acp"); await live.turnEnded({ id: "a1", provider: "acme-acp", parentAgentId: null }, { kind: "completed" }, `t${++turn}`, [{ type: "user_message", text }]); };
  return {
    sent, end, open: (text: string) => live.pending("a1", text),
    /** The queue delivered the last message, and the agent answered it. */
    arrives: async () => { const text = sent.at(-1)!; await live.settled?.("a1", text, true); await end(text); },
    dropped: () => live.settled?.("a1", sent.at(-1)!, false),
    reload: () => { live = worker(); },
  };
}

test("the same instructions don't come again after a plugin reload", async t => {
  const a = await agent(t); a.open("Example instructions."); await a.end();
  assert.equal(a.sent.length, 1); assert.ok(a.sent[0].endsWith(`${INSTRUCTIONS_LEAD}\n\nExample instructions.`)); await a.arrives();
  for (let i = 0; i < 2; i++) { a.reload(); a.open("Example instructions."); await a.end(); await a.end(); }
  assert.equal(a.sent.length, 1, "once, however often it reloads");
});

test("instructions that changed since come once more", async t => {
  const a = await agent(t); a.open("Example instructions."); await a.end(); await a.arrives();
  a.reload(); a.open("New instructions."); await a.end(); assert.equal(a.sent.length, 2); assert.match(a.sent[1], /New instructions\.$/); await a.arrives();
  a.reload(); a.open("New instructions."); await a.end(); assert.equal(a.sent.length, 2);
});

test("a message that was dropped before it reached the agent isn't counted as given", async t => {
  const a = await agent(t); a.open("Example instructions."); await a.end(); assert.equal(a.sent.length, 1);
  await a.dropped(); await a.end(); await a.end(); assert.equal(a.sent.length, 2, "a later turn end carries them"); await a.arrives();
  await a.end(); assert.equal(a.sent.length, 2);
});

test("a message still on its way isn't sent twice", async t => {
  const a = await agent(t); a.open("Example instructions."); await a.end(); await a.end(a.sent[0]); await a.end(); assert.equal(a.sent.length, 1);
});
