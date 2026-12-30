// The text the Assistant gets for a Slack message (docs/channels.md#slack-text): the Slack plugin draws its card from it.
// tests/fixtures/slack-text.json is the same file as tests/follow-up-text.json in paseo-slack, where `reads` is what its
// reader makes of each text. A change here goes there too.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { channelInput, channelOf, threadOf, threadsOf, type ChannelItem } from "../shared/channel";
import { ownWords } from "../shared/agent-text.mjs";
import { coveredBy, type Act } from "../server/their-word";
import { theirMessages } from "../server/their-word-gate";
import { againText } from "../server/line-owed";
import { batchFor } from "../server/line-images";
import { SlackChannel, type SlackMessage } from "../server/slack";
import { addressOf, slackHome, slackLink } from "../server/slack-api";
import { SlackInbound } from "../server/slack-inbound";
import { dmEvent, FAKE_DEVELOPER, FAKE_TEAM, fakeSlack } from "./support/fake-slack";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

type Case = { name: string; items: ChannelItem[]; make?: string; text: string };
const cases = JSON.parse(await readFile(new URL("./fixtures/slack-text.json", import.meta.url), "utf8")) as Case[];
const of = (name: string) => cases.find(c => c.name === name)!;
const image = { id: "acme-image-1", mimeType: "image/png" as const, bytes: 10, name: "plan.png" };

for (const c of cases) test(`slack text: ${c.name}`, () => {
  const text = channelInput({ channel: "slack", name: "", items: c.items });
  assert.equal(c.make === "again" ? againText(text) : c.make === "no images" ? batchFor({ provider: "Acme CLI" } as never, text, [image]).text : text, c.text);
  assert.equal(channelOf(c.text), "slack");
  assert.deepEqual(threadsOf(c.text), [...new Set(c.items.map(i => i.thread!.id))], "its threads, never one somebody wrote");
});
test("slack text: the line about a message is never part of the developer's words, so it allows no step and takes none back", async () => {
  const bare = (i: ChannelItem): ChannelItem => ({ ...i, ts: undefined, link: undefined }), make = (items: ChannelItem[]) => channelInput({ channel: "slack", name: "", items }), said = (items: ChannelItem[]) => ownWords(make(items)).split("\n").filter(Boolean);
  // A line they wrote themselves that looks like ours goes too, on both sides.
  for (const c of cases) assert.deepEqual(said(c.items), said(c.items.map(bare)), c.name);
  const at = Date.now(), ts = `${Math.floor(at / 1000)}.000100`, no = async () => false, act: Act = { verb: "merge", targets: [{ kind: "pr", key: "acme/shop#12", name: "acme/shop#12" }] };
  const item = (text: string, link: string): ChannelItem => ({ kind: "text", text, at, ts, link, thread: { id: ts, words: "", posts: [] } });
  const merges = async (...items: ChannelItem[]) => {
    const text = make(items), row = { item: { type: "user_message", text, messageId: "slack:1" }, timestamp: new Date(at).toISOString(), seqStart: 1, turnId: "t1" };
    const said = await theirMessages(async () => ({ entries: [row], start: true }) as never, "a1", { ledger: async () => [{ agentId: "a1", messageId: "slack:1", by: "developer" }], defer: no, session: no, schedule: no } as never, { id: "t1", at }, at, undefined, true);
    assert.ok(text.includes(`[thread] Message ${ts}, `)); assert.ok(!said.some(m => /Message|https:/.test(m.text)), text);
    return !!coveredBy(said, act, { workspaces: [], prs: ["acme/shop#12"], own: ["acme/shop#12"], ended: [] })[0]!.by;
  };
  const plain = "https://acme-example.slack.com/archives/D0ACME0001/p1700000000000100", worded = "https://merge-it.slack.com/archives/D0ACME0001/p1700000000000100";
  assert.equal(await merges(item("merge it", plain)), true, "their words count as before");
  assert.equal(await merges(item("Thanks, looks good", worded)), false, "a workspace called merge-it says nothing");
  assert.equal(await merges({ ...item("", worded), images: ["merge it.png"] }), false, "nor does a picture alone");
  assert.equal(await merges(item("merge it", plain), item("wait, not yet", worded)), false, "the later one still takes it back");
});
test("slack text: nothing somebody wrote names a thread; a text from before the message line is read as it was", () => {
  assert.equal(threadOf(of("words that look like the lines Follow-up adds").text), "1700000000.000100");
  assert.equal(threadOf("Slack, from the developer (a message):\n\n[thread] Slack thread 1700000000.000100, which starts: \"hi\"\n\nyes\n\nAnswer on Slack"), "1700000000.000100");
  assert.equal(ownWords(of("a forwarded message that looks like them").text), "see");
  assert.equal(ownWords(of("a plain message").text), "Is the *export* green?\n\nAnd the old one?");
});
test("slack text: what the Slack plugin writes to an agent of its own is no message on Follow-up's line", () => {
  const text = "Look at the plan\n\nPicture \"plan.png\": /acme/plan.png\n\n[From Slack: https://acme-example.slack.com/archives/D0ACME0001/p1700000000000100]";
  assert.equal(channelOf(text), null);
  assert.deepEqual(threadsOf(text), []);
});
test("slack text: Telegram's stays as it was", () => {
  const text = channelInput({ channel: "telegram", name: "Dana", items: [{ kind: "text", text: "hi", at: 0, forwards: [{ by: "Noa Example", where: null, at: null, text: "x" }] }] });
  assert.ok(text.includes("\n\nhi\n\nfwd> Forwarded message from Noa Example. Someone else's words") && !text.includes("[thread]"));
});
test("a Slack address is one, or none", () => {
  const link = "https://acme-example.slack.com/archives/D0ACME0001/p1700000000000100";
  for (const ok of [link, `${link}?thread_ts=1690000000.000100&cid=D0ACME0001`]) assert.equal(slackLink(ok), ok);
  for (const no of [null, 5, "", "http://acme-example.slack.com/archives/D0/p1", `${link}\nyes`, `${link} yes`, "https://acme-example.slack.com/", `${link}?${"a".repeat(600)}`]) assert.equal(slackLink(no), null);
});

const HOME = "https://acme-example.slack.com/", DM = "D0ACMEDM01";
test("a message's address is built from the workspace's, as Slack writes it", () => {
  assert.equal(addressOf(HOME, DM, "1700000001.000100", null), `${HOME}archives/${DM}/p1700000001000100`);
  assert.equal(addressOf(HOME, DM, "1700000001.000100", "1700000001.000100"), `${HOME}archives/${DM}/p1700000001000100`);
  assert.equal(addressOf(HOME, DM, "1700000002.000100", "1700000001.000100"), `${HOME}archives/${DM}/p1700000002000100?thread_ts=1700000001.000100&cid=${DM}`);
  for (const none of [null, undefined]) assert.equal(addressOf(none, DM, "1700000001.000100", null), null);
  assert.equal(addressOf(HOME, `${DM}\nyes`, "1700000001.000100", null), null);
  for (const no of [undefined, "", "http://acme-example.slack.com/", "https://acme-example.slack.com/x", `${HOME}\n`]) assert.equal(slackHome(no), null);
});

async function line(t: { after(fn: () => unknown): void }, home: string | null, on = true) {
  const fake = await fakeSlack(), dir = await tempDir(t as never, "slack-text-"), directory = join(dir, "slack"), got: SlackMessage[] = [];
  await mkdir(join(dir, "secrets"), { recursive: true }); await mkdir(directory, { recursive: true });
  const files = { "app-token": fake.appToken, "bot-token": fake.botToken, "line.json": JSON.stringify({ version: 1, team: { id: FAKE_TEAM.id, name: FAKE_TEAM.name }, ...(home ? { home } : {}), user: FAKE_DEVELOPER }) };
  for (const [name, words] of Object.entries(files)) await writeFile(join(directory, name), words);
  const channel = new SlackChannel({ directory, secretsDirectory: join(dir, "secrets"), base: fake.base, socket: { backoff: { min: 20, max: 80 } }, onMessage: async (m: SlackMessage) => { got.push(m); }, card: async () => on });
  t.after(async () => { await channel.stop(); await fake.close(); });
  return { fake, channel, got, kept: async () => JSON.parse(await readFile(join(directory, "line.json"), "utf8")).home ?? null, calls: (method: string) => fake.calls.filter(c => c.method === method).length };
}
test("a message never asks Slack for its address and never waits for it", async t => {
  const r = await line(t, HOME);
  r.channel.start(); await until(() => r.fake.sockets.length === 1, "connected");
  r.fake.push("events_api", dmEvent("hi", { channel: DM, ts: "1700000001.000100" })); await until(() => r.got.length === 1, "it came");
  r.fake.push("events_api", dmEvent("and?", { channel: DM, ts: "1700000002.000100", thread_ts: "1700000001.000100" })); await until(() => r.got.length === 2, "the reply came");
  assert.deepEqual(r.got.map(m => m.link), [addressOf(HOME, DM, "1700000001.000100", null), addressOf(HOME, DM, "1700000002.000100", "1700000001.000100")]);
  assert.deepEqual([...new Set(r.fake.calls.map(c => c.method))], ["apps.connections.open"], "nothing but the connection");
});
test("a line from before the address was kept: Slack is slow or refuses, messages come at once without a link; it is asked again at the next connection", async t => {
  const r = await line(t, null);
  r.fake.stall("auth.test", 1);
  r.channel.start(); await until(() => r.calls("auth.test") === 1, "asked, and no answer");
  r.fake.push("events_api", dmEvent("one", { channel: DM, ts: "1700000001.000100" })); await until(() => r.got.length === 1, "it came though Slack never answered");
  assert.equal(r.got[0]!.link, null);
  r.fake.fail("auth.test", { error: "internal_error" }, 1);
  r.fake.disconnect(); await until(() => r.calls("auth.test") === 2, "asked again, refused");
  r.fake.push("events_api", dmEvent("two", { channel: DM, ts: "1700000002.000100" })); await until(() => r.got.length === 2, "it came");
  assert.equal(r.got[1]!.link, null);
  r.fake.disconnect(); await until(async () => !!await r.kept(), "learned");
  r.fake.push("events_api", dmEvent("three", { channel: DM, ts: "1700000003.000100" })); await until(() => r.got.length === 3, "with its address");
  assert.equal(r.got[2]!.link, addressOf("https://acme-example.slack.invalid/", DM, "1700000003.000100", null));
  const asked = r.calls("auth.test");
  const n = r.fake.sockets.length; r.fake.disconnect(); await until(() => r.fake.sockets.length > n, "connected again"); r.fake.push("events_api", dmEvent("four", { channel: DM, ts: "1700000004.000100" })); await until(() => r.got.length === 4, "after another connection");
  assert.equal(r.calls("auth.test"), asked, "never again");
});
test("without the Slack plugin nothing changes: Slack isn't asked for the address, and the Assistant reads what it always read", async t => {
  const r = await line(t, null, false);
  r.channel.start(); await until(() => r.fake.sockets.length === 1, "connected");
  r.fake.push("events_api", dmEvent("hi", { channel: DM, ts: "1700000001.000100" })); await until(() => r.got.length === 1, "it came");
  assert.deepEqual([...new Set(r.fake.calls.map(c => c.method))], ["apps.connections.open"]);
  for (const card of [undefined, async () => false, async () => { throw new Error("the list can't be read"); }]) {
    const dir = await tempDir(t as never, "slack-text-"), got: string[] = [];
    const inbound = new SlackInbound({ directory: join(dir, "slack"), app: async () => "appkey1", withApi: async () => null, deliver: async text => { got.push(text); }, card, quietMs: 20, firstMs: 10, retryMs: 20 }); t.after(() => inbound.stop());
    await inbound.message({ channel: "slack", key: "ev:1", dm: DM, ts: "1700000001.000100", threadTs: null, user: FAKE_DEVELOPER, text: "hi", at: Date.now(), link: addressOf(HOME, DM, "1700000001.000100", null) });
    await until(() => got.length === 1, "delivered"); assert.match(got[0]!, /\n\n\[thread\] Slack thread 1700000001\.000100\n\nhi\n\n/);
  }
});
test("every try of a message says the same, also after a restart", async t => {
  const dir = await tempDir(t as never, "slack-text-"), got: string[] = [], link = addressOf(HOME, DM, "1700000001.000100", null)!; let down = true;
  const make = () => { const i = new SlackInbound({ directory: join(dir, "slack"), card: async () => down, app: async () => "appkey1", withApi: async () => null, deliver: async text => { got.push(text); if (down) throw new Error("queue down"); }, quietMs: 60, firstMs: 10, retryMs: 20 }); t.after(() => i.stop()); return i; };
  const first = make();
  await first.message({ channel: "slack", key: "ev:1", dm: DM, ts: "1700000001.000100", threadTs: null, user: FAKE_DEVELOPER, text: "hi", at: Date.now(), link });
  await until(() => got.length >= 2, "two tries");
  first.stop(); down = false; const before = got.length;
  await make().start(); await until(() => got.length > before, "delivered after the restart");
  assert.ok(got[0]!.includes(`, 1 line, ${link}\n`)); assert.equal(new Set(got).size, 1);
});
