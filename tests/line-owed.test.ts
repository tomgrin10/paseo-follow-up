import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { againText, AGAIN_LINE, chatOfKey, LineOwed, OWED_FILE, OWED_SETTLE_MS, OWED_START_MS, type LineOwedOptions, type OwedItem, type OwedMessage, type OwedTurnEnd } from "../server/line-owed";
import { channelInput } from "../shared/channel";
import { ownWords } from "../shared/agent-text.mjs";
import { ourSendCanceled } from "../shared/status";
import { tempDir } from "./support/store-temp-dir";

const START = Date.parse("2026-12-24T10:00:00.000Z"), MIN = 60_000;
const QUOTA = "Claude AI usage limit reached|1";

/** An Assistant, a queue and two lines on a clock of their own. Nothing waits for real: `pass` moves the clock and looks. */
async function fixture(t: any, over: Partial<LineOwedOptions> = {}, directory?: string) {
  const dir = directory ?? await tempDir(t, "owed-");
  const f = {
    dir, now: START, agent: "assistant-1" as string | null, turn: null as { at: number | null } | null, away: null as string | null,
    guard: null as { until: number | null } | null, resets: null as number | null, chats: { slack: "D1", telegram: "7" } as Record<string, string | null>,
    items: new Map<string, OwedItem>(), sent: [] as { key: string; text: string; notice: boolean }[], said: [] as { line: string; thread: string | null; text: string; key: string }[], postFails: false,
  };
  const build = () => new LineOwed({
    directory: dir, now: () => f.now, agent: async () => f.agent, turn: () => f.turn, away: async () => f.away, guard: async () => f.guard, resets: async () => f.resets,
    send: async m => { if (f.away) throw new Error(f.away); if (f.items.has(m.key)) return; f.sent.push(m); f.items.set(m.key, { state: "waiting", reason: null, leftAt: null, behind: false, to: null }); },
    item: async key => f.items.get(key) ?? null,
    theirs: async (line, chat) => f.chats[line] === null ? null : f.chats[line] === chat,
    post: async (line, _chat, thread, text, key) => { if (f.postFails) throw new Error("no network"); if (!f.said.some(x => x.key === key)) f.said.push({ line, thread, text, key }); },
    timeZone: () => "Europe/Paris", ...over,
  });
  let owed = build(); t.after(() => owed.stop());
  const message = (n: number, o: Partial<OwedMessage> = {}): OwedMessage => ({ key: `slack:A1:D1:170000000${n}.000100-170000000${n}.000100`, line: "slack", chat: "D1", thread: `170000000${n}.000100`, text: channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: `question ${n}`, at: 0 }] }), images: [], ...o });
  const look = () => owed.settled();
  return {
    f, message, look,
    /** Hand one over, as the line does. */
    take: async (m: OwedMessage) => { await owed.took(m); if (!f.away) f.items.set(m.key, { state: "waiting", reason: null, leftAt: null, behind: false, to: null }); },
    /** The queue says it reached the chat; an idle Assistant starts its turn. */
    reach: async (key: string, o: Partial<OwedItem> = {}) => { f.items.set(key, { state: "sent", reason: null, leftAt: f.now, behind: false, to: f.agent, ...o }); f.turn ??= { at: f.now }; await look(); },
    end: async (kind: OwedTurnEnd["kind"], why: string | null = null) => { const startedAt = f.turn?.at ?? null; f.turn = null; await owed.turnEnded({ agent: f.agent!, startedAt, endedAt: f.now, kind, why, provider: "claude" }); },
    /** An earlier turn is told ended while another one runs. */
    stoppedForIt: (startedAt: number) => owed.turnEnded({ agent: f.agent!, startedAt, endedAt: f.now, kind: "canceled", why: null, provider: "claude", forSend: true }),
    spoke: (thread: string | null, line: "slack" | "telegram" = "slack", chat = "D1") => owed.spoke(line, chat, thread),
    pass: async (ms: number) => { f.now += ms; await look(); },
    restart: async () => { owed.stop(); owed = build(); await owed.start(); },
    kept: async () => (JSON.parse(await readFile(join(dir, OWED_FILE), "utf8")) as { owed: { key: string }[] }).owed.map(o => o.key),
  };
}

test("out of usage: one plain line with why and until when, then the message goes again after the reset and is answered once", async t => {
  const { f, message, take, reach, end, pass, kept, spoke } = await fixture(t);
  const m = message(1);
  f.resets = START + 90 * MIN;
  await take(m); assert.deepEqual(await kept(), [m.key], "on disk before it is handed over");
  await reach(m.key); await pass(3_000); await end("failed", QUOTA);
  assert.equal(f.said.length, 0, "a turn that takes its place gets a moment");
  await pass(OWED_SETTLE_MS);
  assert.deepEqual(f.said.map(x => [x.line, x.thread, x.text]), [["slack", m.thread, "The Assistant is out of Claude usage until 12:30. Your message is kept, and it gets answered then. The same goes for anything you write meanwhile."]]);
  await pass(60 * MIN); assert.equal(f.sent.length, 0, "nothing is tried before the reset");
  // Another one while it's out: kept too, and no second line.
  const n = message(2);
  await take(n); await reach(n.key); await end("failed", QUOTA); await pass(OWED_SETTLE_MS); await pass(OWED_START_MS);
  assert.equal(f.said.length, 1);
  await pass(30 * MIN);
  assert.deepEqual(f.sent.map(x => [x.key, x.notice]), [[`${m.key}:again:1`, false], [`${n.key}:again:1`, false]]);
  assert.equal(f.sent[0]!.text, againText(m.text));
  await reach(`${m.key}:again:1`); await reach(`${n.key}:again:1`);
  await spoke(m.thread); await spoke(n.thread); await end("completed");
  assert.deepEqual(await kept(), []);
  await pass(24 * 60 * MIN);
  assert.equal(f.sent.length, 2); assert.equal(f.said.length, 1);
});

test("no reset time known: it goes again after 5, 15, 30 and then every 60 minutes, with one line for all of it", async t => {
  const { f, message, take, reach, end, pass } = await fixture(t);
  const m = message(1), at: number[] = [];
  await take(m); await reach(m.key); await end("failed", "API Error: Overloaded.");
  for (let i = 1; i <= 5; i++) {
    const from = f.now;
    while (f.sent.length < i) { await pass(MIN / 4); assert.ok(f.now - from < 90 * MIN); }
    at.push(Math.round((f.now - from) / MIN));
    await reach(`${m.key}:again:${i}`); await end("failed", "API Error: Overloaded.");
  }
  assert.deepEqual(at, [5, 15, 30, 60, 60]);
  assert.deepEqual(f.said.map(x => x.text), ["The Assistant stopped with an error before it answered (API Error: Overloaded). Your message is kept, and it gets answered once the Assistant can (next try at 11:05). The same goes for anything you write meanwhile."]);
});

test("stopped: its message goes again; one it had answered by then doesn't", async t => {
  const { f, message, take, reach, end, pass, kept, spoke } = await fixture(t);
  const answered = message(1), open = message(2);
  await take(answered); await take(open); await reach(answered.key); await reach(open.key);
  await spoke(answered.thread);
  await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual(await kept(), [open.key]);
  assert.match(f.said[0]!.text, /^The Assistant was stopped before it answered\. Your message is kept/);
  await pass(5 * MIN);
  assert.deepEqual(f.sent.map(x => x.key), [`${open.key}:again:1`]);
});

test("it wrote 'on it' and then its turn failed: the message stays owed, the line says it stopped before it finished, and it goes again", async t => {
  for (const [why, resets, line] of [
    [QUOTA, START + 90 * MIN, "The Assistant is out of Claude usage until 12:30, and stopped before it finished. Your message is kept, and it gets finished then. The same goes for anything you write meanwhile."],
    ["API Error: Overloaded.", null, "The Assistant stopped with an error before it finished (API Error: Overloaded). Your message is kept, and it gets finished once the Assistant can (next try at 11:05). The same goes for anything you write meanwhile."],
  ] as const) {
    const { f, message, take, reach, end, pass, kept, spoke } = await fixture(t);
    const m = message(1); f.resets = resets;
    await take(m); await reach(m.key); await spoke(m.thread); await end("failed", why); await pass(OWED_SETTLE_MS);
    assert.deepEqual([await kept(), f.said.map(x => [x.thread, x.text])], [[m.key], [[m.thread, line]]]);
    await pass(resets ? 91 * MIN : 5 * MIN);
    assert.deepEqual(f.sent.map(x => [x.key, x.text]), [[`${m.key}:again:1`, againText(m.text)]]);
    // It had said everything the first time: it writes nothing more, and its finished turn settles the message.
    await reach(`${m.key}:again:1`); await end("completed");
    assert.deepEqual([await kept(), f.said.length], [[], 1]);
  }
  assert.match(AGAIN_LINE, /before it finished\. Don't repeat what you already did or wrote; if you had already answered in full, write nothing more\.$/);
});

test("stopped a second time: it isn't sent again, and one line says so; the next message starts afresh", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1), n = message(2);
  for (const x of [m, n]) { await take(x); await reach(x.key); }
  await end("canceled"); await pass(OWED_SETTLE_MS); await pass(5 * MIN); assert.equal(f.sent.length, 2);
  await reach(`${m.key}:again:1`); await reach(`${n.key}:again:1`); await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual(await kept(), []);
  assert.deepEqual(f.said.slice(1).map(x => [x.thread, x.text]), [m, n].map(x => [x.thread, "The Assistant was stopped again before it answered, so your message isn't sent to it again. Write again to have it answered."]));
  await pass(24 * 60 * MIN); assert.deepEqual([f.sent.length, f.said.length], [2, 3]);
  const next = message(3); await take(next); await reach(next.key); await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual([await kept(), f.said.length], [[next.key], 4], "a new message is kept, and its line is said");
});

test("stopped twice in one chat without threads: one line for both messages", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const two = [1, 2].map(i => message(i, { key: `telegram:9:7:4${i}-4${i}`, line: "telegram", chat: "7", thread: null }));
  for (const x of two) { await take(x); await reach(x.key); }
  await end("canceled"); await pass(OWED_SETTLE_MS); await pass(5 * MIN);
  for (const x of two) await reach(`${x.key}:again:1`);
  await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual([await kept(), f.said.length], [[], 2]);
});

test("the second stop counts when another turn follows it, and across a restart", async t => {
  const { f, message, take, reach, end, pass, restart, kept } = await fixture(t);
  const m = message(1);
  await take(m); await reach(m.key); await end("canceled"); f.turn = { at: f.now + 100 }; await pass(MIN); await end("completed");
  await restart(); await reach(`${m.key}:again:1`); await end("canceled"); f.turn = { at: f.now + 100 }; await pass(MIN);
  f.postFails = true; await end("completed"); await restart();
  assert.deepEqual([await kept(), f.sent.length, f.said.length], [[], 1, 0]);
  f.turn = { at: f.now }; await end("completed"); f.postFails = false; await pass(MIN); // a line that couldn't be posted still goes, after another good turn too
  assert.match(f.said.at(-1)!.text, /^The Assistant was stopped again before it answered/);
});

test("only a person's stop counts: Follow-up's own next message, Session Guard and an error don't", async t => {
  const { f, message, take, reach, end, stoppedForIt, pass, kept } = await fixture(t);
  const m = message(1); let i = 0;
  const again = async () => { i++; for (let k = 0; k < 90 && f.sent.length < i; k++) await pass(MIN); assert.equal(f.sent.length, i, "it goes again"); f.now += 5_000; await reach(`${m.key}:again:${i}`); };
  await take(m); await reach(m.key);
  for (let k = 0; k < 2; k++) { const at = f.turn!.at!; f.now += 1_000; f.turn = { at: f.now }; await stoppedForIt(at); await end("completed"); await again(); }
  f.guard = { until: null }; await end("canceled"); await pass(OWED_SETTLE_MS); f.guard = null; await again();
  await end("failed", "API Error: Overloaded."); await again();
  await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual(await kept(), [m.key], "the first real stop");
  await again(); await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual(await kept(), []);
});

test("a Stop just after Follow-up's send is the person's when that send started the turn", async () => {
  const sent = START, end = sent + 6_000;
  assert.equal(ourSendCanceled(sent, end, sent + 900), false, "it stopped the turn the send began");
  assert.equal(ourSendCanceled(sent, end, sent - MIN), true, "a send into a running turn");
  assert.equal(ourSendCanceled(sent, end, 0), true, "a newer turn took its place");
  assert.equal(ourSendCanceled(sent, end, null), true, "not known when it started");
  assert.match(await readFile(new URL("../index.server.ts", import.meta.url), "utf8"), /forSend: event\.outcome\.kind === "canceled" && ourSendCanceled\(queue\.lastSendTo\(event\.agent\.id\), endedAt, startedAt\)/);
});

test("an agent's answer stopped twice says what to do in its own words", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1, { key: "answer:ctx-1", notice: true });
  await take(m); await reach(m.key); await end("canceled"); await pass(OWED_SETTLE_MS); await pass(5 * MIN);
  await reach("answer:ctx-1:again:1"); await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.deepEqual([await kept(), f.said.at(-1)!.text], [[], "The Assistant was stopped again before it told you an answer you asked for, so the answer isn't sent to it again. Ask it again to get it."]);
});

test("a stopped turn another one follows says nothing, and what it left goes as soon as that one ends", async t => {
  const { f, message, take, reach, end, pass } = await fixture(t);
  const m = message(1);
  await take(m); await reach(m.key); await end("canceled");
  f.turn = { at: f.now + 100 }; await pass(10 * MIN);
  assert.deepEqual([f.said.length, f.sent.length], [0, 0]);
  await end("completed");
  assert.deepEqual([f.said.length, f.sent.map(x => x.key)], [0, [`${m.key}:again:1`]]);
});

test("off, or on another host: said after two minutes, and the line's own retry hands it over when it's back", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  f.away = "The Assistant is off. Turn it on in Follow-up settings."; f.agent = null;
  const m = message(1), tg = message(2, { key: "telegram:9:7:41-41", line: "telegram", chat: "7", thread: null });
  await take(m); await take(tg);
  await pass(OWED_START_MS - 1); assert.equal(f.said.length, 0);
  await pass(1);
  assert.deepEqual(f.said.map(x => [x.line, x.thread]), [["slack", m.thread], ["telegram", null]], "once on each line");
  assert.equal(f.said[0]!.text, "The Assistant is off. Turn it on in Follow-up settings. Your message is kept, and it gets answered once the Assistant can. The same goes for anything you write meanwhile.");
  await pass(60 * MIN); assert.equal(f.said.length, 2); assert.equal(f.sent.length, 0);
  f.away = null; f.agent = "assistant-2";
  await take(m); await reach(m.key); await take(tg); await reach(tg.key); await end("completed");
  assert.deepEqual(await kept(), []);
});

test("busy with something else: once per turn that the message is next; its own long turn says nothing", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  f.turn = { at: START - 5 * MIN };
  const a = message(1), b = message(2);
  await take(a); await reach(a.key); await pass(30_000); await take(b); await reach(b.key);
  await pass(OWED_START_MS);
  assert.deepEqual(f.said.map(x => [x.thread, x.text]), [[a.thread, "The Assistant is still busy with something else. Your message is next."]]);
  await end("completed"); assert.deepEqual(await kept(), []);
  const c = message(3); await take(c); await reach(c.key); await pass(40 * MIN);
  assert.equal(f.said.length, 1);
});

test("a message Paseo queued behind the running turn isn't answered by that turn's end", async t => {
  const { f, message, take, reach, end, kept, pass } = await fixture(t);
  f.turn = { at: START - MIN };
  const m = message(1); await take(m); await reach(m.key, { behind: true }); await pass(1_000);
  await end("completed"); assert.deepEqual(await kept(), [m.key]);
  f.turn = { at: f.now + 5 }; await pass(1_000); await end("completed");
  assert.deepEqual(await kept(), []);
});

test("a turn Paseo stopped to make room for the message isn't the message's: nothing is said and it isn't sent again", async t => {
  for (const startedAt of [START - MIN, 0]) { // told ended before, or after, the message's own turn started
    const { f, message, take, reach, stoppedForIt, end, kept, pass } = await fixture(t);
    f.turn = { at: START - MIN };
    const m = message(1); await take(m); f.now += 1_000; await reach(m.key);
    f.turn = { at: f.now + 50 }; await stoppedForIt(startedAt); await pass(5 * MIN);
    assert.deepEqual([f.said.length, f.sent.length, await kept()], [0, 0, [m.key]]);
    await end("completed"); assert.deepEqual([await kept(), f.sent.length], [[], 0]);
  }
});

test("Session Guard holds it: until when, nothing is sent while it does, and the turn it resumes counts", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1);
  await take(m); await reach(m.key); f.guard = { until: START + 3 * 60 * MIN }; await end("canceled"); await pass(OWED_SETTLE_MS);
  assert.equal(f.said[0]!.text, "The Assistant is paused at its usage limit until 14:00. Your message is kept, and it gets answered then. The same goes for anything you write meanwhile.");
  for (let i = 0; i < 36; i++) await pass(5 * MIN);
  assert.equal(f.sent.length, 0);
  f.guard = null; f.turn = { at: f.now }; await pass(10 * MIN); await end("completed");
  assert.deepEqual([await kept(), f.sent.length], [[], 0]);
});

test("Session Guard lets go and nothing resumes: it goes again", async t => {
  const { f, message, take, reach, end, pass } = await fixture(t);
  const m = message(1);
  await take(m); await reach(m.key); f.guard = { until: null }; await end("canceled"); await pass(OWED_SETTLE_MS);
  f.guard = null; await pass(5 * MIN); assert.equal(f.sent.length, 0); await pass(MIN);
  assert.deepEqual(f.sent.map(x => x.key), [`${m.key}:again:1`]);
});

test("a restart at any point keeps what is owed, says nothing twice and sends nothing twice", async t => {
  const x = await fixture(t), { f, message, take, reach, end, pass, restart, kept } = x;
  const m = message(1);
  await take(m); await restart(); await reach(m.key); await end("failed", QUOTA); await restart();
  await pass(OWED_SETTLE_MS); await restart(); await pass(MIN);
  assert.equal(f.said.length, 1);
  await pass(5 * MIN); await restart(); await pass(MIN);
  assert.deepEqual(f.sent.map(s => s.key), [`${m.key}:again:1`]);
  // The turn that had it ended while this worker didn't run: unseen, so it goes again rather than being forgotten.
  await reach(`${m.key}:again:1`); f.turn = null; await restart(); await pass(OWED_START_MS); await pass(15 * MIN);
  assert.deepEqual(f.sent.map(s => s.key), [`${m.key}:again:1`, `${m.key}:again:2`]);
  await reach(`${m.key}:again:2`); await end("completed"); await restart();
  assert.deepEqual(await kept(), []);
  await take(m); assert.deepEqual(await kept(), [], "a hand-over tried again after its answer isn't owed again");
});

test("a turn that ends before the queue says the message left still counts", async t => {
  const { f, message, take, end, pass, look, kept } = await fixture(t);
  const m = message(1);
  await take(m); f.now += 1_000; const left = f.now; f.turn = { at: f.now + 10 }; f.now += 500; await end("failed", QUOTA);
  f.items.set(m.key, { state: "sent", reason: null, leftAt: left, behind: false, to: f.agent }); await look();
  await pass(OWED_SETTLE_MS); assert.equal(f.said.length, 1); assert.deepEqual(await kept(), [m.key]);
});

test("a turn that fails at once, told ended before it's told started, still counts for a message Paseo had queued", async t => {
  const { f, message, take, end, pass } = await fixture(t);
  const m = message(1);
  await take(m); f.now += 100; f.turn = null;
  f.items.set(m.key, { state: "sent", reason: null, leftAt: f.now, behind: true, to: f.agent });
  f.now += 100; await end("failed", QUOTA); await pass(OWED_SETTLE_MS);
  assert.equal(f.said.length, 1); await pass(5 * MIN); assert.equal(f.sent.length, 1);
});

test("the Assistant was archived before it got the message: the next one gets it, without a line", async t => {
  const { f, message, take, look } = await fixture(t);
  const m = message(1);
  await take(m); f.items.set(m.key, { state: "gone", reason: "The agent was archived, so the message wasn't sent.", leftAt: null, behind: false, to: null });
  f.agent = null; await look();
  assert.deepEqual([f.sent.map(x => x.key), f.said.length], [[`${m.key}:again:1`], 0]);
});

test("a line that can't be posted goes later; a line that is someone else's now gets nothing and nothing goes again", async t => {
  const { f, message, take, reach, end, pass, kept } = await fixture(t);
  const m = message(1);
  await take(m); await reach(m.key); f.postFails = true; await end("failed", QUOTA); await pass(OWED_SETTLE_MS);
  assert.equal(f.said.length, 0); f.postFails = false; await pass(MIN); assert.equal(f.said.length, 1);
  f.chats.slack = null; await pass(60 * MIN); assert.deepEqual([await kept(), f.sent.length], [[m.key], 0], "not connected: it waits");
  f.chats.slack = "D2"; await pass(60 * MIN);
  assert.deepEqual([await kept(), f.sent.length, f.said.length], [[], 0, 1]);
});

test("an agent's answer for the line is kept the same way, and goes again as a notice", async t => {
  const { f, message, take, reach, end, pass } = await fixture(t);
  const m = message(1, { key: "answer:ctx-1", notice: true, text: "Follow-up notice: an answer for the developer, asked on Slack in thread 1700000001.000100:\n[thread] They asked: x" });
  await take(m); await reach(m.key); await end("failed", QUOTA); await pass(OWED_SETTLE_MS);
  assert.match(f.said[0]!.text, /An answer you asked for is here, and you get it once the Assistant can/);
  await pass(5 * MIN); assert.deepEqual(f.sent.map(x => [x.key, x.notice]), [["answer:ctx-1:again:1", true]]);
});

test("sent again, a message says so under its first line and is still only the developer's words", () => {
  const text = channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: "yes, ship it", at: 0 }] });
  const again = againText(text);
  assert.deepEqual([again.split("\n")[0], again.split("\n")[2]], [text.split("\n")[0], AGAIN_LINE]);
  assert.equal(ownWords(again), ownWords(text));
  assert.equal(chatOfKey("slack:A1:D1:1.1-2.2#2"), "D1"); assert.equal(chatOfKey("telegram:9:7:41-42"), "7");
});

test("a line's message can be the first thing after a start: it doesn't wait for an event to bring Paseo's API", async () => {
  const src = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  const at = src.indexOf("const handToAssistant = "), hand = src.slice(at, src.indexOf("const handLine = ", at));
  assert.match(hand, /api \? begin\(api\) : withDaemon\(client => begin\(apiOver\(client\)\)\)/);
  assert.doesNotMatch(hand, /if \(!api\) throw/);
});

test("with nothing owed there is no file and no timer", async t => {
  const { f, look } = await fixture(t);
  await look(); await assert.rejects(readFile(join(f.dir, OWED_FILE)));
});

test("decisions: kept like an answer, and the plain lines say it's a decision", async t => {
  const { f, message, take, reach, end, pass } = await fixture(t);
  const m = message(1, { key: "decisions:slack:ws-export:Q1", notice: true, text: "Follow-up notice: open decisions for the developer, asked on Slack:\nQ1:" });
  await take(m); await reach(m.key);
  await end("failed", QUOTA);
  await pass(OWED_SETTLE_MS);
  assert.match(f.said[0]!.text, /A decision you're needed for is here, and you get it/);
  assert.doesNotMatch(f.said[0]!.text, /answer you asked for/);
});
