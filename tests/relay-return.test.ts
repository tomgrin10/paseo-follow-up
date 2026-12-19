import test from "node:test";
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { RELAY_STATUS_AFTER_MS, RelayReturn, type RelayRequest, type RelayRoute } from "../server/relay-return";
import { tempDir } from "./support/store-temp-dir";

// a-request-ends-where-it-started: a question asked on Telegram gets its answer back on Telegram, however the agent
// answered, and a slow one gets one status. Every string here is invented.

const CHAT = 5150, BOT = "4242", ASKED = 6120;
type Sent = { route: RelayRoute; text: string; key: string; agentId: string | null };

async function setup(t: { after(fn: () => unknown): void }, over: { route?: () => Promise<RelayRoute | null>; send?: (s: Sent) => boolean } = {}) {
  const directory = await tempDir(t, "relay-return-");
  let now = 1_800_000_000_000;
  const sent: Sent[] = [];
  let routes = 0;
  const relay = new RelayReturn({
    directory,
    route: over.route ?? (async () => { routes++; return { chatId: CHAT, bot: BOT, replyTo: ASKED }; }),
    send: async (route, text, key, agentId) => { const s = { route, text, key, agentId }; if (over.send && !over.send(s)) return false; sent.push(s); return true; },
    name: async id => id === "ws-checkout" ? "acme checkout" : "acme docs",
    now: () => now,
  });
  t.after(() => relay.stop());
  return { relay, sent, directory, move: (ms: number) => { now += ms; }, at: () => new Date(now).toISOString(), routes: () => routes };
}

const ask = (over: Partial<RelayRequest> = {}): RelayRequest => ({
  id: "ctx-1a2b3c4d", workspaceId: "ws-checkout", askedOf: "agent-checkout", state: "asking", answer: null, error: null,
  deliveredAt: null, origin: { channel: "telegram" }, ...over,
});

test("relay: an answer to a question asked on Telegram goes back there once, threaded to the agent that answered", async t => {
  const { relay, sent, at } = await setup(t);
  await relay.changed([ask()]);
  assert.deepEqual(sent, [], "nothing while it is asking");
  const answered = ask({ state: "answered", answer: "Two checks are left; the rest is green.", deliveredAt: at() });
  await relay.changed([answered]);
  await relay.changed([answered]);
  assert.equal(sent.length, 1, "once");
  assert.deepEqual(sent[0], { route: { chatId: CHAT, bot: BOT, replyTo: ASKED }, text: "<b>acme checkout</b> answered:\n\nTwo checks are left; the rest is green.", key: "relay:ctx-1a2b3c4d", agentId: "agent-checkout" });
});

test("relay: an answer captured from the agent's own chat, none captured, or a failed ask each say so on Telegram; a withdrawn one says nothing", async t => {
  const { relay, sent } = await setup(t);
  const ids = ["ctx-00000001", "ctx-00000002", "ctx-00000003", "ctx-00000004"];
  await relay.changed(ids.map(id => ask({ id })));
  await relay.changed([
    ask({ id: ids[0], state: "chat", answer: "It shipped in the last beta." }),
    ask({ id: ids[1], state: "chat", answer: null }),
    ask({ id: ids[2], state: "failed", error: "the agent is gone" }),
    ask({ id: ids[3], state: "withdrawn" }),
  ]);
  assert.deepEqual(sent.map(s => s.text), [
    "<b>acme checkout</b> answered:\n\nIt shipped in the last beta.",
    "acme checkout answered in its own chat, and I couldn't read it from here. Open it in Paseo to see the answer.",
    "acme checkout couldn't take your question (the agent is gone). Ask again, or open it in Paseo.",
  ]);
});

test("relay: no answer in time sends one short status, never silence; the answer still follows", async t => {
  const { relay, sent, at, move } = await setup(t);
  const delivered = ask({ deliveredAt: at() });
  await relay.changed([delivered]);
  move(RELAY_STATUS_AFTER_MS - 1);
  await relay.changed([delivered]);
  assert.equal(sent.length, 0);
  move(1);
  await relay.changed([delivered]);
  await relay.changed([delivered]);
  assert.deepEqual(sent.map(s => [s.key, s.text]), [["relay-status:ctx-1a2b3c4d", "Still with acme checkout. Its answer comes here as soon as it replies."]]);
  await relay.changed([{ ...delivered, state: "answered", answer: "Done now." }]);
  assert.deepEqual(sent.map(s => s.key), ["relay-status:ctx-1a2b3c4d", "relay:ctx-1a2b3c4d"]);
});

test("relay: questions asked in Paseo cost nothing (no route read, no file, no send)", async t => {
  const { relay, sent, directory, routes } = await setup(t);
  await relay.changed([ask({ origin: null }), ask({ id: "ctx-0000000a", origin: null, state: "answered", answer: "Yes." })]);
  assert.equal(routes(), 0);
  assert.deepEqual(sent, []);
  assert.deepEqual(await readdir(directory).catch(() => []), []);
});

test("relay: an answer never goes through another bot, and a request first seen settled is never guessed a chat", async t => {
  let bot = BOT;
  const { relay, sent } = await setup(t, { route: async () => ({ chatId: CHAT, bot }) });
  await relay.changed([ask()]);
  bot = "9999"; // another bot connected while the agent worked
  await relay.changed([ask({ state: "answered", answer: "Fine." })]);
  await relay.changed([ask({ id: "ctx-0000000b", state: "answered", answer: "Fine." })]); // a restart lost its asking moment
  assert.deepEqual(sent, []);
});

test("relay: a send that couldn't go (Telegram unreachable) goes on a later change", async t => {
  let up = false;
  const { relay, sent } = await setup(t, { send: () => up });
  await relay.changed([ask()]);
  const answered = ask({ state: "answered", answer: "Merged." });
  await relay.changed([answered]);
  assert.deepEqual(sent, []);
  up = true;
  await relay.changed([answered]);
  assert.equal(sent.length, 1);
});

test("relay: the binding survives a restart, so the answer still goes back", async t => {
  const first = await setup(t);
  await first.relay.changed([ask()]);
  first.relay.stop();
  const sent: string[] = [];
  const kept = new RelayReturn({ directory: first.directory, route: async () => ({ chatId: CHAT, bot: BOT }), send: async (_r, _t, key) => { sent.push(key); return true; }, name: async () => "acme checkout" });
  t.after(() => kept.stop());
  await kept.changed([ask({ state: "answered", answer: "Yes." })]);
  assert.deepEqual(sent, ["relay:ctx-1a2b3c4d"]);
});

test("relay: a decision the agent opens while handling a Telegram question goes to that chat, once; other agents' decisions don't", async t => {
  const { relay, sent, at } = await setup(t);
  const open = ask({ deliveredAt: at() });
  await relay.changed([open]);
  const q = { id: "Q7", title: "Which retry policy?", question: "The flaky job needs a policy before the rc.", options: [{ letter: "A", label: "Retry twice" }, { letter: "B", label: "Fail fast" }] };
  assert.equal(await relay.decision("agent-docs", "ws-docs", q, [open]), false, "another agent's decision stays in Paseo");
  assert.equal(await relay.decision("agent-checkout", "ws-checkout", q, [open]), true);
  assert.equal(await relay.decision("agent-checkout", "ws-checkout", q, [{ ...open, origin: null }]), false, "a question asked in Paseo");
  assert.deepEqual(sent.map(s => [s.key, s.agentId]), [["relay-q:ctx-1a2b3c4d:Q7", "agent-checkout"]]);
  assert.equal(sent[0].text, "<b>acme checkout</b> needs a decision: <b>Which retry policy?</b>\nThe flaky job needs a policy before the rc.\nA. Retry twice\nB. Fail fast\nAnswer it in Paseo, in Needs you.");
});
