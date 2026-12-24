import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { RELAY_FILE, RelayReturn, type RelayRequest, type RelayRoute } from "../server/relay-return";
import { tempDir } from "./support/store-temp-dir";

// a-request-ends-where-it-started: where a question was asked on a line is kept for the decisions an agent opens while it
// handles it. Its answer goes to the Assistant (tests/answers-back.test.ts). Every string here is invented.

const CHAT = 5150, BOT = "4242", ASKED = 6120;

async function setup(t: { after(fn: () => unknown): void }, route?: () => Promise<RelayRoute | null>) {
  const directory = await tempDir(t, "relay-return-");
  let routes = 0;
  const make = () => { const r = new RelayReturn({ directory, route: route ?? (async () => { routes++; return { chatId: CHAT, bot: BOT, replyTo: ASKED }; }), now: () => 1_800_000_000_000 }); t.after(() => r.stop()); return r; };
  return { relay: make(), make, directory, routes: () => routes };
}

const ask = (over: Partial<RelayRequest> = {}): RelayRequest => ({
  id: "ctx-1a2b3c4d", workspaceId: "ws-checkout", askedOf: "agent-checkout", state: "asking", answer: null, error: null,
  deliveredAt: "2027-01-15T08:00:00.000Z", origin: { channel: "telegram" }, ...over,
});

test("relay: a decision the agent opens while handling a Telegram question goes to that chat; other agents' and Paseo's don't", async t => {
  const { relay, make } = await setup(t);
  const open = ask();
  await relay.changed([open]);
  assert.equal(await relay.routeFor("agent-docs", [open]), null, "another agent's decision stays in Paseo");
  assert.deepEqual(await relay.routeFor("agent-checkout", [open]), { chatId: CHAT, bot: BOT, replyTo: ASKED }, "quoting the question it came from");
  assert.equal(await relay.routeFor("agent-checkout", [{ ...open, origin: null }]), null, "a question asked in Paseo");
  assert.equal(await relay.routeFor("agent-checkout", [{ ...open, state: "answered" }]), null, "no longer handling it");
  assert.deepEqual(await make().routeFor("agent-checkout", [open]), { chatId: CHAT, bot: BOT, replyTo: ASKED }, "a restart keeps where it was asked");
});

test("relay: questions asked in Paseo cost nothing (no route read, no file)", async t => {
  const { relay, directory, routes } = await setup(t);
  await relay.changed([ask({ origin: null }), ask({ id: "ctx-0000000a", origin: null, state: "answered", answer: "Yes." })]);
  assert.equal(routes(), 0);
  assert.deepEqual(await readdir(directory).catch(() => []), []);
});

test("relay: a decision never goes through another bot, and a request first seen settled is never guessed a chat", async t => {
  let bot = BOT;
  const { relay, directory } = await setup(t, async () => ({ chatId: CHAT, bot }));
  await relay.changed([ask()]);
  bot = "9999"; // another bot connected while the agent worked
  assert.equal(await relay.routeFor("agent-checkout", [ask()]), null);
  await relay.changed([ask(), ask({ id: "ctx-0000000b", state: "answered", answer: "Fine." })]);
  assert.deepEqual(JSON.parse(await readFile(join(directory, RELAY_FILE), "utf8")).bound.map((b: { id: string }) => b.id), ["ctx-1a2b3c4d"]);
});

test("relay (answers-come-back-to-the-assistant): a settled question is saved as answered, so an older version after a rollback doesn't send it again", async t => {
  const { relay, directory } = await setup(t);
  await relay.changed([ask()]);
  await relay.changed([ask({ state: "answered", answer: "Merged." })]);
  const { version, bound } = JSON.parse(await readFile(join(directory, RELAY_FILE), "utf8"));
  assert.equal(version, 1);
  assert.deepEqual(bound, [{ id: "ctx-1a2b3c4d", chatId: CHAT, bot: BOT, replyTo: ASKED, at: 1_800_000_000_000, answered: 1_800_000_000_000, status: null }]);
});
