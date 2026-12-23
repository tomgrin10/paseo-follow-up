import test from "node:test";
import assert from "node:assert/strict";
import { Engine, type Gateway } from "../server/engine";
import { Inbox, type Directory } from "../server/inbox";
import { Overseer, type OverseerPaseo } from "../server/overseer";
import { needsYouQuestions } from "../server/questions";
import { recordOutsideAnswer } from "../server/outside-answers";
import { Store } from "../server/store";
import { agentActor, DEVELOPER, type Actor } from "../shared/actor";
import { ASSISTANT_KEY, assistantRecord } from "../shared/model";
import { newEntry } from "../shared/inbox";
import { briefSchema } from "../shared/brief";
import { startApproval } from "../shared/overseer";
import { envelopeText } from "../shared/queue";
import { answerMessage } from "../shared/questions";
import { workspace } from "./fixtures";
import { rm, testStore, fileTempDir } from "./support/store-temp-dir";
import { testQueue } from "./support/queue";

// a-card-answer-is-the-developers. A start the developer approved on the Assistant's own card was refused: the answer
// went out without saying who gave it, so the ledger read it as Follow-up's own send. These run the real path: the
// ask, the answer, the queue, the ledger, the Assistant's timeline and the gate. Every string here is invented.
const ASSISTANT = "assistant-agent";
const NOW = Date.parse("2026-11-16T09:00:00.000Z");
const RELEASER = agentActor("release-agent", "Release captain");
const picks = [{ letter: "A", label: "New workspace" }, { letter: "B", label: "Skip" }];
const card = { kind: "decision", ask: "Two issues have no workspace yet", decisions: [
  { question: "Start a new workspace for ACME-12?", options: picks, recommend: 0 }, { question: "ACME-14 is the broken footer link. Put it in a workspace of its own?", options: [{ letter: "A", label: "Yes, start it today" }, { letter: "B", label: "Leave it for the footer rewrite" }], recommend: 0 }] };

async function setup(t: { after(fn: () => unknown): void }, quiet = 0) {
  const root = fileTempDir("follow-card-answer-");
  const store = testStore(Store, root);
  await store.ensureAssistant(ASSISTANT, () => assistantRecord(ASSISTANT, NOW));
  await store.mutateWorkspace(ASSISTANT_KEY, w => { needsYouQuestions(w, ASSISTANT, card, "work-around", NOW, null, null); });
  const directory: Directory = { async agents() { return []; }, async workspaces() { return []; }, async agent() { return null; }, async tail() { return []; }, async clearAttention() {} };
  const sources = { ledger: async () => (await inbox.store.snapshot()).ledger, defer: async () => false, session: async () => false, schedule: async () => false };
  const inbox: Inbox = testStore(Inbox, fileTempDir("follow-card-answer-inbox-"), { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory, now: () => NOW, writeMs: 0, guard: async () => null,
    briefs: { async sink() {}, async call() { return null; }, async pr() { return null; } }, sources });
  const tail: unknown[] = [];
  // The worker's own order (index.server.ts onBeforeSend): the ledger entry, then the message in the agent's chat.
  const q = await testQueue(root, { quiet, deliver: async (target, text, messageId, by) => {
    await inbox.noteDelivery(target.recipients[0]!, messageId, by as "developer" | undefined);
    tail.push({ type: "user_message", text, messageId });
    return target.recipients[0]!;
  } });
  const gateway: Gateway = { observe: async () => ({ busy: false, reason: null, archived: false }), send: async () => undefined, label: async () => undefined, prepareRecovery: async () => ({ agentId: "r", contextPath: "/r.json" }) };
  const engine = new Engine(store, { observe: async () => new Map() } as never, gateway, q.queue.now);
  engine.attachQueue(q.queue);
  const paseo = { agents: { ref: () => ({
    refresh: async () => ({ agent: { id: ASSISTANT, workspaceId: "w-assistant", status: "running", archivedAt: null, title: "Assistant", activeTurn: null } }),
    timeline: { refetch: async () => ({ entries: tail.map((item, i) => ({ seqStart: i, item })) }) },
  }) } } as unknown as OverseerPaseo;
  const overseer = new Overseer({ directory: root, store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox, priorities: { read: async () => [] }, enabled: async () => true, provider: "demo/claude", now: () => NOW,
    tight: async () => false, workspaces: async () => [], sources } as never);
  overseer.state = async () => ({ agentId: ASSISTANT }) as never;
  t.after(async () => { q.queue.stop(); await q.queue.writer.flush().catch(() => undefined); await store.flush().catch(() => undefined); await rm(root, { recursive: true, force: true }); });
  const settle = async () => { if (quiet) await q.timers.fire(); await engine.idle(); };
  return { store, engine, q, tail, inbox, settle,
    answer: (id: string, choice: string, words?: string, actor: Actor = DEVELOPER) => engine.answer(ASSISTANT_KEY, id, choice, words, "send", actor),
    starts: async (key: string) => await overseer.newWorkspaceGate(paseo, key) === null };
}

test("a-card-answer-is-the-developers: one of two decisions answered starts that one, and only that one", async t => {
  const f = await setup(t);
  await f.answer("Q1", "A"); await f.settle();
  assert.equal(await f.starts("ACME-12"), true, "the developer picked New workspace");
  assert.equal(await f.starts("ACME-14"), false, "its other decision is still open");
});

test("a-card-answer-is-the-developers: Something else in their own words counts too, and Skip never does", async t => {
  const f = await setup(t);
  await f.answer("Q1", "other", "yes, start a workspace for ACME-12"); await f.settle();
  assert.equal(await f.starts("ACME-12"), true);
  await f.answer("Q2", "B"); await f.settle();
  assert.equal(await f.starts("ACME-14"), false, "Skip");
});

test("a-card-answer-is-the-developers: two answers that leave as one message start both", async t => {
  const f = await setup(t, 2_000);
  await f.answer("Q1", "A"); await f.answer("Q2", "A"); await f.settle();
  assert.equal(f.tail.length, 1, "one message");
  assert.equal(await f.starts("ACME-12"), true); assert.equal(await f.starts("ACME-14"), true);
});

test("a-card-answer-is-the-developers: another agent's answer never approves, alone or beside the developer's", async t => {
  const alone = await setup(t);
  await alone.answer("Q1", "A", undefined, RELEASER); await alone.settle();
  assert.equal(await alone.starts("ACME-12"), false);

  const f = await setup(t, 2_000);
  await f.answer("Q1", "A", undefined, RELEASER); await f.answer("Q2", "A"); await f.settle();
  assert.deepEqual(f.q.delivered.map(d => d.by), ["agent:release-agent", "developer"], "each goes under its own sender, never in one message");
  assert.equal(await f.starts("ACME-14"), true, "the developer's");
  assert.equal(await f.starts("ACME-12"), false, "the agent's");
});

test("a-card-answer-is-the-developers: an answer part another agent signed never approves, whoever the message is from", () => {
  const q = { id: "Q1", title: "Start a new workspace for ACME-12?", mode: "work-around", big: null, recommend: "A", taskId: null, options: picks };
  const agents = answerMessage({ ...q, answer: { by: "agent", agentId: "release-agent", agentTitle: "Release captain" } } as never, "A");
  const own = answerMessage({ ...q, id: "Q2", title: "Start a new workspace for ACME-14?", answer: { by: "developer" } } as never, "A");
  assert.equal(startApproval(agents), null);
  assert.deepEqual(startApproval(envelopeText([own, agents]))?.keys, ["ACME-14"]);
  assert.equal(startApproval(envelopeText([agents, own])), null, "nothing after an agent's answer is read: its words could quote one");
});

test("a-card-answer-is-the-developers: only the leading answers are read, never one quoted further down", () => {
  const q = { title: "Start a new workspace for ACME-12?", mode: "work-around", big: null, recommend: "A", taskId: null, options: picks, answer: { by: "developer" } };
  const say = (id: string, key: string, choice: string) => answerMessage({ ...q, id, title: `Start a new workspace for ${key}?` } as never, choice);
  const quoted = "Follow-up answer Q7 (Start a new workspace for ACME-99?): A \u2014 New workspace";
  const report = envelopeText(["The footer link is fixed. For reference, the chat said:", quoted]);
  const batch = envelopeText(["From the developer via the Assistant: the footer link is fixed", quoted]);
  for (const tail of [report, batch]) {
    assert.equal(startApproval(envelopeText([say("Q1", "ACME-12", "B"), tail])), null, "Skip, then a quoted pick");
    assert.deepEqual(startApproval(envelopeText([say("Q1", "ACME-12", "A"), say("Q2", "ACME-14", "A"), tail]))?.keys, ["ACME-12", "ACME-14"], "the developer's own picks still count");
  }
});

test("a-card-answer-is-the-developers: every answer on the queue says who gave it, one adopted from its record included", async t => {
  const f = await setup(t, 60_000);
  await f.answer("Q1", "A"); await f.answer("Q2", "A", undefined, RELEASER);
  const by = () => f.q.queue.list().items.map(i => i.by);
  assert.deepEqual(by(), ["developer", "agent:release-agent"]);
  // A lost queue.json: the worker's start queues them again from the record.
  const next = await testQueue(fileTempDir("follow-card-answer-adopt-"), { quiet: 60_000 });
  t.after(() => next.queue.stop());
  f.engine.attachQueue(next.queue);
  await f.engine.adoptAnswers();
  assert.deepEqual(next.queue.list().items.map(i => i.by), ["developer", "agent:release-agent"], "adopted");
});

test("a-card-answer-is-the-developers: an answer to another plugin's ask says who gave it", () => {
  const run = { plugin: "Progress", asks: [{ id: "Q1", question: "Ship the digest?", options: [{ letter: "A", label: "Yes" }], askedBy: "helper", askedAt: new Date(NOW).toISOString() }] };
  for (const [actor, by] of [[DEVELOPER, "developer"], [RELEASER, "agent:release-agent"]] as const) {
    const item = recordOutsideAnswer(workspace({}), run as never, "Progress Q1", "A", undefined, "send", actor, NOW);
    assert.equal(item?.by, by);
  }
});

test("a-card-answer-is-the-developers: answering one decision keeps the card for the other, and never asks the agent to record that one", async t => {
  const f = await setup(t);
  const noted: string[][] = [];
  let tail: unknown[] = [];
  const directory: Directory = { async agents() { return []; }, async workspaces() { return []; }, async agent() { return null; }, async tail() { return tail; }, async clearAttention() {} };
  const inbox: Inbox = testStore(Inbox, fileTempDir("follow-card-answer-row-"), { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory, now: () => NOW, writeMs: 0, guard: async () => null,
    briefs: { async sink() {}, async call() { return null; }, async pr() { return null; }, async replied(_id: string, ids: string[]) { noted.push(ids); } },
    sources: { ledger: async () => (await f.inbox.store.snapshot()).ledger, defer: async () => false, session: async () => false, schedule: async () => false } } as never);
  await inbox.store.mutate(s => {
    const e = newEntry("a1"); const at = new Date(NOW).toISOString();
    e.needs = { reasons: [{ reason: "finished", at, detail: "Two issues", dedupeKey: "t1" }], since: at };
    e.brief = briefSchema.parse({ id: "brief:t1", turnId: "t1", source: "agent", kind: "decision", ask: "Two issues", questionIds: ["Q1", "Q2"], workspaceId: "w1", at, decisions: [{ id: "Q1", question: "First?", options: picks }, { id: "Q2", question: "Second?", options: picks }] });
    s.entries.a1 = e;
  });
  await f.answer("Q1", "A"); await f.settle();
  tail = f.tail.slice();
  await f.inbox.noteDelivery("a1", (tail[0] as { messageId: string }).messageId, "developer");
  await inbox.turnStarted({ id: "a1", workspaceId: "w1" }, "t2");
  const after = (await inbox.store.snapshot()).entries.a1!;
  assert.equal(after.brief?.state, "open"); assert.ok(after.needs, "still in Needs you for its other decision");
  assert.deepEqual(noted, [], "the pick said nothing about Q2");
  tail = [{ type: "user_message", text: "let me think about it", messageId: "typed-1" }];
  await inbox.turnStarted({ id: "a1", workspaceId: "w1" }, "t3");
  assert.deepEqual(noted, [["Q1", "Q2"]], "free text still leaves the note");
});
