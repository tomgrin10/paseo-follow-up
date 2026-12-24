// Telegram's setup in Settings (docs/channels.md#the-token): the bot's token through a masked box, then Start in its
// chat. Against the local fake; every name, id and token is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CODE_TRIES, CODE_TTL_MS, TelegramChannel, TOKEN_FILE, type InboundMessage } from "../server/telegram";
import { tokenText } from "../server/telegram-text";
import { telegramPasteSchema, telegramStatusSchema } from "../shared/channel";
import { pasted } from "../client/in-turn";
import { fakeTelegram, type FakeTelegram } from "./support/fake-telegram";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

type T = { after(fn: () => unknown): void };
const ALICE = 7001, MALLORY = 6666;
const RENEWED = "4242:the-same-bot-after-revoke-invented-abc";
const OTHER_BOT = "5151:another-bot-of-this-person-invented-abcdefg";
const WRONG = `9999:${"q7".repeat(16)}`;
const said = (from: number, text: string) => ({ message: { message_id: from, date: 1_700_000_000, chat: { id: from, type: "private" as const }, from: { id: from, is_bot: false, first_name: from === ALICE ? "Alice" : "Mallory" }, text } });

async function rig(t: T, given?: FakeTelegram, onMessage?: (m: InboundMessage) => Promise<void>, backoff = { min: 20, max: 100 }) {
  const fake = given ?? await fakeTelegram({ alsoTokens: [RENEWED, OTHER_BOT] }); t.after(() => fake.close());
  const root = await tempDir(t as never, "tg-setup-"), directory = join(root, "telegram");
  const logs: string[] = [], clock = { ahead: 0 };
  const make = (onMessage?: (m: InboundMessage) => Promise<void>) => new TelegramChannel({ directory, onMessage, secretsDirectory: join(root, "secrets"), base: fake.base, log: l => logs.push(l), now: () => Date.now() + clock.ahead, poll: { timeoutS: 1, backoff } });
  const channel = make(onMessage);
  channel.start(); t.after(() => channel.stop());
  const kept = () => readFile(join(directory, TOKEN_FILE), "utf8").catch(() => null);
  const pair = async () => { fake.push(said(ALICE, `/start ${(await channel.status()).pairing!.code}`)); await until(async () => (await channel.status()).paired.length === 1, "paired"); };
  return { fake, channel, make, directory, logs, clock, kept, pair };
}

test("telegram setup, start to end: BotFather's whole message connects, the code is ready at once, and Start finishes", async t => {
  const r = await rig(t);
  assert.deepEqual([(await r.channel.status()).connected, (await r.channel.status()).code], [false, null]);
  const paste = await r.channel.paste(`Done! Congratulations on your new bot.\nUse this token to access the HTTP API:\n${r.fake.token}\nKeep your token secure.`);
  assert.deepEqual(telegramPasteSchema.parse(paste), { ok: true, retry: false, problem: null, fix: null });
  const up = telegramStatusSchema.parse(await r.channel.status());
  assert.deepEqual([up.connected, up.bot, up.paired, up.code], [true, "@acme_assistant_bot", [], { state: "open", left: null }]);
  assert.equal(up.pairing!.link, `https://t.me/acme_assistant_bot?start=${up.pairing!.code}`);
  assert.equal((await stat(join(r.directory, TOKEN_FILE))).mode & 0o777, 0o600);
  await r.pair();
  const done = await r.channel.status();
  assert.deepEqual([done.paired.map(p => p.name), done.code, done.pairing], [["Alice"], null, null]);
  assert.ok(!JSON.stringify([up, done, paste, r.logs]).includes(r.fake.token), "the token is in no answer, status or log");
});

test("telegram setup: what is wrong with a paste is said in plain words, never with the paste, and keeps nothing", async t => {
  const r = await rig(t);
  const say = async (text: string) => {
    const answer = await r.channel.paste(text);
    assert.equal(answer.ok, false);
    assert.ok(answer.problem);
    assert.ok(!JSON.stringify([answer, r.logs]).includes("q7q7"), "never what was pasted");
    return answer;
  };
  assert.equal((await say(`hello q7q7q7q7`)).problem, tokenText.shape.problem);
  assert.equal((await say(`${WRONG} ${r.fake.token}`)).problem, tokenText.several.problem);
  assert.equal(r.fake.calls.length, 0, "neither was sent to Telegram");
  const refused = await say(WRONG);
  assert.deepEqual([refused.problem, refused.retry], [tokenText.refused.problem, false]);
  r.fake.fail("getMe", 502, "Bad Gateway", 100);
  const down = await say(r.fake.token);
  assert.deepEqual([down.problem, down.retry], [tokenText.unreachable.problem, true], "Telegram down: the same token can be tried again");
  assert.deepEqual([(await r.channel.status()).connected, await r.kept()], [false, null]);
  assert.ok(!(await readdir(r.directory).catch(() => [] as string[])).includes(TOKEN_FILE));
});

test("telegram setup: a refused token pasted over a working one changes nothing", async t => {
  const r = await rig(t);
  await r.channel.paste(r.fake.token); await r.pair();
  assert.equal((await r.channel.paste(WRONG)).ok, false);
  const s = await r.channel.status();
  assert.deepEqual([s.connected, s.paired.length, (await r.kept())!.trim()], [true, 1, r.fake.token]);
});

const asked = (r: { fake: FakeTelegram }, n: number) => until(() => r.fake.calls.filter(c => c.method === "getMe").length === n, `check ${n} reached Telegram`);

test("telegram setup: Disconnect while a token is being checked stays disconnected, from the box and from an agent's file", async t => {
  const secret = async (r: Awaited<ReturnType<typeof rig>>) => {
    const file = join(r.directory, "..", "secrets", "s1", "TELEGRAM_BOT_TOKEN");
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, RENEWED + "\n", { mode: 0o600 });
    return file;
  };
  for (const [from, start] of Object.entries({
    box: async (r: Awaited<ReturnType<typeof rig>>) => { const check = r.channel.paste(RENEWED); return check.then(a => [a.ok, a.retry, a.problem]); },
    file: async (r: Awaited<ReturnType<typeof rig>>) => r.channel.connect(await secret(r)).then(() => "connected", (e: Error) => [false, false, e.message]),
  })) {
    const r = await rig(t);
    await r.channel.paste(r.fake.token); await r.pair();
    const answer = r.fake.hold("getMe"), checked = start(r);
    await asked(r, 2);
    assert.equal((await r.channel.disconnect()).connected, false);
    answer();
    assert.deepEqual(await checked, [false, false, tokenText.overtaken.problem], from);
    const s = await r.channel.status();
    assert.deepEqual([s.connected, s.paired, s.code, s.pairing, await r.kept()], [false, [], null, null, null], `${from}: no token file, nobody connected, no code`);
    assert.equal(JSON.parse(await readFile(join(r.directory, "pairing.json"), "utf8")).code, null, `${from}: no code on disk either`);
    await until(async () => (await r.channel.status()).transport.state === "off", "the poller is off");
    assert.equal(r.fake.calls.filter(c => c.method === "getUpdates" && c.token === RENEWED).length, 0, `${from}: never polled`);
    // Nothing is stuck: the same token connects again when it's pasted again.
    assert.equal((await r.channel.paste(RENEWED)).ok, true);
    assert.deepEqual([(await r.channel.status()).connected, (await r.channel.status()).code?.state], [true, "open"]);
  }
});

test("telegram setup: the newer of two tokens wins when the older one's check ends later; a refused newer one doesn't count", async t => {
  const r = await rig(t);
  const answer = r.fake.hold("getMe"), older = r.channel.paste(r.fake.token);
  await asked(r, 1);
  assert.equal((await r.channel.paste(RENEWED)).ok, true);
  const { code } = (await r.channel.status()).pairing!;
  answer();
  assert.equal((await older).problem, tokenText.overtaken.problem);
  assert.deepEqual([(await r.kept())!.trim(), (await r.channel.status()).pairing!.code], [RENEWED, code], "the newer token and its code stay");
  const again = r.fake.hold("getMe"), good = r.channel.paste(r.fake.token);
  await asked(r, 3);
  assert.equal((await r.channel.paste(WRONG)).problem, tokenText.refused.problem);
  again();
  assert.equal((await good).ok, true);
  assert.equal((await r.kept())!.trim(), r.fake.token);
});

test("telegram setup: two people with one name: Remove takes the one it was pressed for, an id its owner, the name both", async t => {
  const r = await rig(t);
  await r.channel.paste(r.fake.token);
  const twins = [7001, 7002];
  const pairTwins = async () => {
    await r.channel.unpair();
    for (const [i, id] of twins.entries()) {
      const code = (await r.channel.pair()).pairing!.code;
      const m = said(id, `/start ${code}`); m.message.from.first_name = "Alice";
      r.fake.push(m);
      await until(async () => (await r.channel.status()).paired.length === i + 1, `person ${i + 1}`);
    }
    return (await r.channel.status()).paired;
  };
  const left = async () => (await r.channel.chats()).map(u => u.userId);
  const people = await pairTwins();
  assert.deepEqual(people.map(p => p.name), ["Alice", "Alice"]);
  await r.channel.unpair(String(people[1]!.at));
  assert.deepEqual(await left(), [7001]);
  await pairTwins(); await r.channel.unpair("7001");
  assert.deepEqual(await left(), [7002]);
  await pairTwins(); await r.channel.unpair("Alice");
  assert.deepEqual(await left(), []);
});

test("telegram setup: a new token for the same bot keeps who is paired, and the old one's refusal is gone at once", async t => {
  const r = await rig(t);
  await r.channel.paste(r.fake.token); await r.pair();
  r.fake.fail("getUpdates", 401, "Unauthorized", 1);
  await until(async () => (await r.channel.status()).transport.state === "unauthorized", "revoked");
  assert.equal((await r.channel.paste(RENEWED)).ok, true);
  const s = await r.channel.status();
  assert.deepEqual([s.transport.state, s.paired.map(p => p.name), s.code], ["polling", ["Alice"], null], "Settings reads this once: it must not still say refused");
  assert.equal((await r.kept())!.trim(), RENEWED);
});

test("telegram setup: the code says when tries are left, when it's used up and when it ran out, and a new one starts clean", async t => {
  const r = await rig(t);
  await r.channel.paste(r.fake.token);
  const { code } = (await r.channel.status()).pairing!;
  const wrong = code === "ZZZZZZ" ? "YYYYYY" : "ZZZZZZ";
  r.fake.push(said(MALLORY, wrong));
  await until(async () => (await r.channel.status()).code?.left === CODE_TRIES - 1, "one wrong try");
  assert.equal((await r.channel.status()).code!.state, "open");
  for (let i = 1; i < CODE_TRIES; i++) r.fake.push(said(MALLORY, wrong));
  await until(async () => (await r.channel.status()).code?.state === "used-up", "used up");
  assert.deepEqual((await r.channel.pair()).code, { state: "open", left: null });
  r.clock.ahead = CODE_TTL_MS + 1_000;
  const late = await r.channel.status();
  assert.deepEqual([late.code?.state, late.pairing], ["gone", null]);
  assert.deepEqual((await r.channel.pair()).code, { state: "open", left: null });
});

test("telegram setup: the box is masked, emptied with the answer and sent with a plain call; setup never leaves for the Assistant", async () => {
  const src = await readFile(join(import.meta.dirname, "..", "client", "telegram-settings.tsx"), "utf8");
  // React Query keeps a mutation's variables, so the token goes with a plain call, from one place.
  assert.match(src, /await send\(\{ text: given \}\)/);
  assert.equal([...src.matchAll(/telegramTokenRpc/g)].length, 2, "the import and its one use");
  assert.doesNotMatch(src, /mutationFn:[^\n]*(send|given)/);
  assert.match(src, /if \(!paste\.retry\) hold\(""\);/);
  assert.match(src, /secureTextEntry/);
  assert.match(src, /const whole = pasted\(value, v\); .*turns\.later\("token", whole\)/, "only a paste is checked by itself: a typed token waits for Enter or Check");
  assert.doesNotMatch(src, /openAssistant|request_secrets|secret_file/);
  const worker = await readFile(join(import.meta.dirname, "..", "server", "agent-parity.ts"), "utf8");
  assert.match(worker, /"follow\.telegram-token": \{ exempt: /, "no agent tool takes a pasted token");
});

test("telegram setup: a token typed by hand is never sent half-typed; a paste is", () => {
  let typed = "";
  for (const letter of RENEWED) { assert.equal(pasted(typed, typed + letter), false); typed += letter; }
  assert.equal(pasted("", RENEWED), true);
  assert.equal(pasted(WRONG, RENEWED), true, "pasted over another one");
});

test("telegram setup: a new token for the same bot loses no message: one being handled and one waiting each arrive once", async t => {
  const got: string[] = []; let go!: () => void; const gate = new Promise<void>(r => { go = r; });
  const r = await rig(t, undefined, async m => { got.push(m.message.text!); if (got.length === 1) await gate; });
  await r.channel.paste(r.fake.token); await r.pair();
  r.fake.push(said(ALICE, "ship the invoice page")); await until(() => got.length === 1, "the first is being handled");
  r.fake.push(said(ALICE, "then the refund mail"));
  await until(async () => (await r.channel.poller.backlog()).pending === 2, "the second waits");
  assert.equal((await r.channel.paste(RENEWED)).ok, true);
  await until(() => r.fake.calls.some(c => c.method === "getUpdates" && c.token === RENEWED), "the new token polls");
  go();
  await until(async () => (await r.channel.poller.backlog()).pending === 0 && got.length >= 2, "both handled");
  r.fake.push(said(ALICE, "and tell me")); await until(() => got.includes("and tell me"), "the line goes on");
  assert.deepEqual(got, ["ship the invoice page", "then the refund mail", "and tell me"]);
});

test("telegram setup: a message that waits through a new token and a restart still arrives, once", async t => {
  const fail = async () => { throw new Error("the Assistant is away"); };
  const r = await rig(t, undefined, fail, { min: 60_000, max: 60_000 });
  await r.channel.paste(r.fake.token); await r.pair();
  r.fake.push(said(ALICE, "ship the invoice page"));
  await until(() => r.logs.some(l => l.includes("failed (try 1)")), "it failed once and waits");
  await r.channel.paste(RENEWED);
  await r.channel.stop();
  const got: string[] = [], next = r.make(async m => { got.push(m.message.text!); });
  next.start(); t.after(() => next.stop());
  await until(() => got.length === 1, "after the restart");
  await until(async () => (await next.poller.backlog()).pending === 0, "marked done");
  assert.deepEqual(got, ["ship the invoice page"]);
  // Another bot's updates mean nothing here: its token starts clean.
  assert.equal(JSON.parse(await readFile(join(r.directory, "inbox.json"), "utf8")).done.length > 0, true);
  await next.paste(OTHER_BOT);
  assert.equal(await readFile(join(r.directory, "inbox.json"), "utf8").catch(() => null), null);
});
