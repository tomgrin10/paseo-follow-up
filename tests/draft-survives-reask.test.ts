// a-re-sent-ask-keeps-its-draft. 2026-12-19, the developer: "When I'm answering a needs you card in the card itself,
// sometimes the card disappears and appears again, because the agent continues working and bumps it up again, but I
// lose all my text I wrote". Root cause: an agent that re-states an open ask at each turn end (needs_you
// questions=["Q7"]) makes a new brief every turn and the old one reads superseded. Every brief card still mounted
// for the old brief (the agent's chat, the pill, Home's pane) then treated "this brief is no longer open" as "its
// decisions are settled" and cleared their drafts: the question's draft, shared with the new card and the view, went
// with it. A brief-only decision was keyed by the brief's id, so a re-sent one started empty too. These render the
// real QuestionBody and BriefCard under the native stand-in.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { questionSchema, type Question } from "../shared/questions";
import { briefSchema, type Brief } from "../shared/brief";
import { clock, workspace } from "./fixtures";
import { act, colors, create, createElement, theme } from "./support/render";

type Node = { type: unknown; props: Record<string, any> };
type Rendered = { root: { findAll(f: (n: Node) => boolean): Node[] }; update(el: unknown): void; unmount(): void };
const { QuestionBody } = await import("../client/questions");
const { BriefCard } = await import("../client/brief");
const { forgetDrafts, getDraft } = await import("../client/question-draft");
const { questionDraftKey } = await import("../shared/question-draft");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };

const at = new Date(clock).toISOString();
const later = new Date(clock + 60_000).toISOString();
const question: Question = questionSchema.parse({
  id: "Q7", title: "Which cache?", question: "Which cache should the importer use?", askedBy: "main-agent", askedAt: at, mode: "stop",
  options: [{ letter: "A", label: "In memory" }, { letter: "B", label: "On disk" }, { letter: "C", label: "None" }],
});
const w = workspace({ questions: [question] });
const asked = (id: string, when: string): Brief => briefSchema.parse({ id, source: "agent", kind: "decision", ask: "Which cache?", at: when, workspaceId: w.id, questionIds: [question.id],
  decisions: [{ id: question.id, question: question.question, options: question.options }] });
const first = asked("brief:turn-1", at);
// The agent kept working and, at its next turn end, pointed at the same open question again.
const again = asked("brief:turn-2", later);
// A brief-only decision (no tracked question behind it), re-stated word for word at the next turn end.
const own = (id: string, when: string): Brief => briefSchema.parse({ id, source: "agent", kind: "decision", ask: "Which name?", at: when, workspaceId: w.id, questionIds: [],
  decisions: [{ id: "D1", question: "Which name should the flag take?", options: [{ letter: "A", label: "enable_cache" }, { letter: "B", label: "enable_disk_cache" }] }] });
let live: Brief = again;
rpc.reply = name => name === "follow.inbox-brief" ? { brief: live } : null;
const deps = { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => w };

const clients: QueryClient[] = [];
test.after(() => { for (const c of clients) c.clear(); });

async function mount(el: unknown) {
  let r!: Rendered;
  const orig = console.error; console.error = () => {};
  const client = clients[clients.push(testQueryClient({ defaultOptions: { queries: { retry: false } } })) - 1];
  try { await act(async () => { r = create(createElement(QueryClientProvider, { client }, el)); }); await settle(); }
  finally { console.error = orig; }
  const all = (f: (n: Node) => boolean) => r.root.findAll(n => typeof n.type !== "string" && f(n)).concat(r.root.findAll(f));
  // A card's controls wait until the server confirms it is the open one ("checking"): press once that has landed.
  const control = (label: RegExp) => all(x => typeof x.props.onPress === "function" && label.test(String(x.props.accessibilityLabel ?? "")))[0];
  const press = async (label: RegExp) => {
    await act(() => until(() => { const n = control(label); return !!n && !n.props.disabled && !n.props.accessibilityState?.disabled; }, `an enabled control labelled ${label}`));
    const n = control(label); await act(() => { n.props.onPress(); });
  };
  const type = async (text: string) => { const n = all(x => typeof x.props.onChangeText === "function")[0]; assert.ok(n, "the answer field"); await act(() => { n.props.onChangeText(text); }); };
  const field = () => all(x => typeof x.props.onChangeText === "function")[0]?.props.value as string | undefined;
  const checked = () => all(x => (x.props.accessibilityRole === "radio" || x.props.accessibilityState?.selected !== undefined) && (x.props.accessibilityState?.checked || x.props.accessibilityState?.selected)).map(x => String(x.props.accessibilityLabel ?? ""));
  const update = async (next: unknown) => { await act(async () => { r.update(createElement(QueryClientProvider, { client }, next)); }); await settle(); };
  return { update, press, type, field, checked, unmount: () => { const orig = console.error; console.error = () => {}; try { r.unmount(); } finally { console.error = orig; } } };
}
// Lets the cards' live-brief reads land (every enabled query has its data and none is fetching), so a history card has
// read that it is history and a fresh card knows it is the open one.
const landed = (c: QueryClient) => c.isFetching() === 0 && c.getQueryCache().getAll().every(q => q.isDisabled() || q.state.status !== "pending");
const settle = () => act(() => until(() => clients.every(landed), "the cards' live-brief reads"));
const body = () => mount(createElement(QuestionBody, { workspace: w, question, theme, now: clock, compact: false }));
const card = (b: Brief) => mount(createElement(BriefCard, { item: { data: b }, theme: { colors }, layout: { compact: false }, agentId: "main-agent", deps }));

test("the agent re-sends the open ask: the old card going superseded keeps the pick and note typed on it", async () => {
  forgetDrafts({ device: true });
  live = first;
  const old = await card(first);
  await old.press(/^B\. On disk/);
  await old.type("Under the cache dir");
  old.unmount();
  // Next turn end: a new brief points at Q7 again. The agent's chat still shows the old card (now history) above the new one.
  live = again;
  const history = await card(first);
  const fresh = await card(again);
  await settle();
  assert.equal(getDraft(questionDraftKey(w.id, question.id))?.words, "Under the cache dir", "the old card going superseded never drops the question's draft");
  assert.equal(fresh.field(), "Under the cache dir", "the re-sent card shows the note");
  assert.ok(fresh.checked().some(l => /^B\./.test(l)), "and B still picked");
  history.unmount(); fresh.unmount();
  const view = await body();
  assert.equal(view.field(), "Under the cache dir", "the view's Needs-you card shows it too");
  view.unmount();
});

test("a draft typed in the Needs-you card survives the chat's superseded card mounting beside it", async () => {
  forgetDrafts({ device: true });
  live = again;
  const view = await body();
  await view.press(/Something else/);
  await view.type("Redis, it's already deployed");
  const history = await card(first);
  await settle();
  assert.equal(getDraft(questionDraftKey(w.id, question.id))?.words, "Redis, it's already deployed", "the draft is kept");
  assert.equal(view.field(), "Redis, it's already deployed", "the Needs-you card keeps what was typed");
  history.unmount(); view.unmount();
});

test("a brief-only decision re-sent word for word keeps its draft", async () => {
  forgetDrafts({ device: true });
  live = own("brief:own-1", at);
  const a = await card(live);
  await settle();
  await a.press(/^Something else/);
  await a.type("enable_importer_cache");
  a.unmount();
  const b1 = own("brief:own-1", at);
  live = own("brief:own-2", later);
  const history = await card(b1);
  const fresh = await card(live);
  await settle();
  assert.equal(fresh.field(), "enable_importer_cache", "the re-sent decision shows the words typed on the first card");
  history.unmount(); fresh.unmount();
});

test("an answered question still drops its draft (storage never grows)", async () => {
  forgetDrafts({ device: true });
  live = again;
  const view = await body();
  await view.press(/Something else/);
  await view.type("Never sent from here");
  view.unmount();
  const answered = questionSchema.parse({ ...question, answer: { choice: "A", at, by: "agent", delivery: { state: "recorded", to: null, at, messageId: null } } });
  const b = await mount(createElement(QuestionBody, { workspace: { ...w, questions: [answered] }, question: answered, theme, now: clock, compact: false }));
  b.unmount();
  assert.equal(getDraft(questionDraftKey(w.id, question.id)), undefined);
});

// The card's own Reply (invariant 280) was component state: any remount, or the same ask re-sent on a newer brief, lost it.
const review = (id: string, when: string): Brief => briefSchema.parse({ id, source: "agent", kind: "review", ask: "Look over the importer change before I merge it", at: when, workspaceId: w.id, questionIds: [], decisions: [] });

test("the card's Reply keeps its words through a remount and the same ask re-sent", async () => {
  forgetDrafts({ device: true });
  live = review("brief:rv-1", at);
  const a = await card(live);
  await settle();
  await a.press(/^Reply to this card/);
  await a.type("Looks fine, but rename the flag");
  a.unmount();
  live = review("brief:rv-2", later);
  const history = await card(review("brief:rv-1", at));
  const fresh = await card(live);
  await settle();
  assert.equal(fresh.field(), "Looks fine, but rename the flag", "the re-sent card's Reply is open with the words");
  await fresh.press(/^Close the reply without sending/);
  assert.equal(fresh.field(), undefined, "Cancel closes it");
  history.unmount(); fresh.unmount();
  const again2 = await card(live);
  await settle();
  assert.equal(again2.field(), undefined, "and Cancel discarded it: nothing comes back");
  again2.unmount();
});

test("a card settled earlier never takes a draft started since for the same ask", async () => {
  forgetDrafts({ device: true });
  const answeredEarlier = briefSchema.parse({ ...own("brief:own-1", at), state: "answered", outcome: "You picked A", outcomeAt: at });
  live = own("brief:own-2", later);
  const fresh = await card(live);
  await settle();
  await fresh.press(/^Something else/);
  await fresh.type("enable_importer_cache");
  const history = await card(answeredEarlier);
  await settle();
  assert.equal(fresh.field(), "enable_importer_cache", "the old answered card leaves the new draft alone");
  history.unmount(); fresh.unmount();
});

test("draftsToDrop: a brief's own state never drops a tracked question's draft", async () => {
  const { draftsToDrop } = await import("../shared/question-draft");
  const decisions = [{ id: "Q7" }, { id: "D1" }];
  for (const state of ["open", "superseded", "answered", "signed"]) {
    const kept = draftsToDrop({ state, questionIds: ["Q7"], decisions }, () => false);
    assert.ok(!kept.decisions.some(d => d.id === "Q7"), `${state}: an open question's draft stays`);
    const ended = draftsToDrop({ state, questionIds: ["Q7"], decisions }, () => true);
    assert.ok(ended.decisions.some(d => d.id === "Q7"), `${state}: an ended question's draft goes`);
  }
  assert.deepEqual(draftsToDrop({ state: "superseded", questionIds: [], decisions }, () => true), { decisions: [], reply: false }, "superseded drops nothing of its own");
  assert.deepEqual(draftsToDrop({ state: "answered", questionIds: [], decisions }, () => true).reply, true, "settled by the developer: its own drafts go");
});

// CodeRabbit on #1084: the daemon's clock decides when a card settled, the device's when a draft was typed. Clean-up
// compares the brief each draft was typed on (the daemon's time for both), so a device clock behind the daemon's never
// lets an old settled card take a newer card's draft.
test("an old settled card keeps a newer card's draft even when the daemon's clock is ahead of the device's", async () => {
  forgetDrafts({ device: true });
  const ahead = new Date(Date.now() + 3_600_000).toISOString(); // the daemon, an hour ahead of this device, says it settled then
  const answeredEarlier = briefSchema.parse({ ...own("brief:own-1", at), state: "answered", outcome: "You picked A", outcomeAt: ahead });
  live = own("brief:own-2", later);
  const fresh = await card(live);
  await fresh.press(/^Something else/);
  await fresh.type("enable_importer_cache");
  const history = await card(answeredEarlier);
  assert.equal(fresh.field(), "enable_importer_cache", "the old answered card leaves the new card's draft alone");
  history.unmount(); fresh.unmount();
});

test("a brief-only draft never comes back on a decision whose options changed meaning", async () => {
  const { decisionDraftKey } = await import("../shared/question-draft");
  const q = "Which cache?";
  const ab = [{ letter: "A", label: "Memory" }, { letter: "B", label: "Disk" }];
  const ba = [{ letter: "A", label: "Disk" }, { letter: "B", label: "Memory" }];
  assert.equal(decisionDraftKey("w", { id: "D1", question: q, options: ab }), decisionDraftKey("w", { id: "D2", question: q, options: ab }), "word for word, at another position: the same draft");
  assert.notEqual(decisionDraftKey("w", { id: "D1", question: q, options: ab }), decisionDraftKey("w", { id: "D1", question: q, options: ba }), "options reordered: another draft");
});

test("a send clears only what was drafted before it started", async () => {
  forgetDrafts({ device: true });
  const { setDraft, clearDraft } = await import("../client/question-draft");
  const key = questionDraftKey(w.id, "Q99");
  setDraft(key, { words: "typed in another copy while the send was in flight" }, 2_000);
  clearDraft(key, { before: 1_000 });
  assert.equal(getDraft(key)?.words, "typed in another copy while the send was in flight");
  clearDraft(key, { before: 2_000 });
  assert.equal(getDraft(key), undefined);
});

// CodeRabbit on #1084: a pane keeps one card mounted while its brief changes (keepAgentBrief), so what that card drew
// for the old brief (answered here, Done pressed) must not stand for the new one, and the card's live check must re-read.
test("a card kept mounted for a newer brief drops the old brief's answered state and checks the newer one", async () => {
  forgetDrafts({ device: true });
  live = review("brief:rv-1", at);
  const props = (b: Brief) => ({ item: { data: b }, theme: { colors }, layout: { compact: false }, agentId: "main-agent", deps });
  const c = await mount(createElement(BriefCard, props(live)));
  await c.press(/^Reply to this card/);
  await c.type("Rename the flag first");
  await c.press(/^Send reply/);
  // The next read already holds the agent's newer ask; the pane hands the same card the newer brief.
  const next = briefSchema.parse({ ...review("brief:rv-2", later), ask: "Look over the importer change again" });
  live = next;
  await c.update(createElement(BriefCard, props(next)));
  await c.press(/^Reply to this card/);
  assert.equal(c.field(), "", "the newer ask is open, with its own empty Reply");
  c.unmount();
});
