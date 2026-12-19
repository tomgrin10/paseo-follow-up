// answering-is-optimistic (AGENTS.md invariant 138). 2026-11-27, the developer on a phone: "When answering a question,
// it sometimes takes a couple of moments for it to register it seems, I want the ux to be instant and optimistic, if
// the send fails handle it well." After Send on a Something else answer in the panel the card stayed exactly as it was
// (the option picked, the words in the field) with only a "Sending to the main agent" toast, until the RPC replied and
// the follow.get refetch landed: two round trips over the relay. Root cause: QuestionBody kept the answer in
// pending-answers but nothing read it except the pill, so every other surface waited for the server's copy. Now every
// surface reads its workspaces through one overlay (shared/optimistic-answers.ts), applied by the shared stores.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { questionSchema, OTHER, isOpen, type Question } from "../shared/questions";
import { developerAnswer } from "../server/questions";
import { withPendingAnswers, settledAnswers, withSettledBrief, answerLanded, type InFlightAnswer } from "../shared/optimistic-answers";
import { liteHistory } from "../shared/lite-list";
import { activeNeeds, needsYou } from "../shared/attention";
import { buildHome, homeCounts } from "../shared/home";
import { pillState } from "../shared/headline";
import { activity } from "../shared/activity";
import { listEntry, type ListWorkspace } from "../shared/list";
import type { InboxRow } from "../shared/inbox";
import type { Workspace } from "../shared/model";
import { clock, workspace } from "./fixtures";
import { until } from "./support/until";
import { act, create, createElement, theme } from "./support/render";

type Node = { type: unknown; props: Record<string, any> };
const { QuestionBody } = await import("../client/questions");
const pending = await import("../client/pending-answers");
const { createLiveStore } = await import("../client/live");
const { rpcCalls, rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpcCalls: { name: string; input: Record<string, unknown> }[]; rpc: { reply: (name: string, input: unknown) => unknown } };


// Fictional: acme's billing workspace asks which retry policy to use.
const question: Question = questionSchema.parse({
  id: "Q5", title: "Which retry policy?", question: "How should failed charges retry?", askedBy: "main-agent",
  askedAt: new Date(clock).toISOString(), mode: "stop", recommended: "A",
  options: [{ letter: "A", label: "Retry once after a day" }, { letter: "B", label: "Retry hourly" }, { letter: "C", label: "Never retry" }],
});
const typed = "Retry twice, then email the customer";
const ws = (patch: Partial<Workspace> = {}) => workspace({ id: "w-acme", mainAgentId: "main-agent", questions: [question], ...patch });
const key = pending.pendingKey;
const entry = (p: Partial<InFlightAnswer> = {}): Record<string, InFlightAnswer> => ({ [key("w-acme", "Q5")]: { choice: OTHER, words: typed, at: clock, ...p } });
const row = (patch: Partial<InboxRow> = {}): InboxRow => ({ agentId: "main-agent", workspaceId: "w-acme", title: "Main", workspaceTitle: "acme billing", multiRoot: false, status: "idle", delegatedFrom: null, resumesAt: null,
  lastActivityAt: new Date(clock).toISOString(), needs: { reasons: [{ reason: "finished", at: new Date(clock).toISOString(), detail: "Asks Q5", dedupeKey: "finished" }], since: new Date(clock).toISOString() },
  snooze: null, signedOffAt: null, undoable: false, seq: 1, muteTurn: false, enable_finish_flags: true,
  brief: { kind: "decision", source: "agent", state: "open", ask: "Which retry policy?", questionIds: ["Q5"], at: new Date(clock).toISOString() }, ...patch });
/** Every count a surface draws for one workspace: the panel's block and pill (needsYou), the header dot (activeNeeds), Home and the sidebar (homeCounts). */
const counts = (w: Workspace) => ({ needs: needsYou(w, clock).length, dot: activeNeeds(w).length, home: homeCounts(buildHome({ rows: [row()], tracked: [w], paseo: [], now: clock })).needs, open: w.questions.filter(isOpen).length });
/** The server's copy after the same answer: developerAnswer is what follow.answer-question records. */
const recorded = (action: "send") => { const w = structuredClone(ws()); developerAnswer(w, "Q5", OTHER, typed, action, clock); return w; };

test("an answer in flight reads as answered at once, exactly as the server records it", () => {
  for (const action of ["send"] as const) {
    const w = withPendingAnswers(ws(), entry(), key);
    const q = w.questions[0];
    const server = recorded(action).questions[0];
    assert.equal(isOpen(q), false, `${action}: not open`);
    assert.equal(q.answer?.delivery.state, server.answer?.delivery.state, `${action}: the server's delivery state`);
    assert.deepEqual([q.answer?.choice, q.answer?.words, q.answer?.by], [server.answer?.choice, server.answer?.words, server.answer?.by]);
    // Every surface's count agrees with the server's copy, so nothing moves when it lands.
    assert.deepEqual(counts(w), counts(recorded(action)), `${action}: counts match the server's copy`);
  }
});

test("counts drop on every surface at once, and a failure brings them back", () => {
  const before = counts(ws());
  assert.ok(before.needs >= 1 && before.dot >= 1 && before.home >= 1 && before.open === 1, "the open question counts everywhere");
  const sent = counts(withPendingAnswers(ws(), entry(), key));
  assert.deepEqual(sent, { needs: 0, dot: 0, home: counts(recorded("send")).home, open: 0 }, "Send: out of Needs you and the dot; Home and the sidebar as the server's copy will say");
  const failed = withPendingAnswers(ws(), entry({ error: "Paseo is offline" }), key);
  assert.deepEqual(counts(failed), before, "a failed send: open again, every count back");
  const w = ws(); assert.equal(withPendingAnswers(w, {}, key), w, "nothing in flight: the same object (identity caches hold)");
});

test("invariant 292: an entry kept before 2.7 by Copy or Put in chat is a draft: never drawn as answered, and dropped", () => {
  for (const action of ["copy", "chat"]) {
    const w = withPendingAnswers(ws(), entry({ action }), key);
    assert.equal(w.questions[0].answer, null, `${action}: still open`);
    assert.deepEqual(needsYou(w, clock).map(i => i.kind), ["question"], `${action}: still asks`);
    assert.deepEqual(settledAnswers(ws(), entry({ action }), key), [key("w-acme", "Q5")], `${action}: the kept draft is dropped`);
  }
});

test("the brief that asked the question resolves with it, as the worker resolves it", () => {
  const answered = withPendingAnswers(ws(), entry(), key);
  assert.equal(withSettledBrief(row(), answered).brief?.state, "answered");
  assert.equal(withSettledBrief(row(), ws()).brief?.state, "open", "still open while the question is");
  const r = row(); assert.equal(withSettledBrief(r, undefined), r);
});

test("a sent answer stops the row asking on the pill, Home and the sidebar, as the delivered message will", () => {
  const sent = withSettledBrief(row(), withPendingAnswers(ws(), entry(), key));
  assert.equal(sent.needs, null, "the developer's message clears the flag (shared/inbox.ts rule #11)");
  assert.equal(pillState({ row: row(), items: [], recent: null, now: clock })?.mode, "flag", "the pill asks before the answer");
  assert.equal(pillState({ row: sent, items: [], recent: null, now: clock }), null, "and is gone the moment it is sent");
  assert.equal(homeCounts(buildHome({ rows: [sent], tracked: [], paseo: [], now: clock })).needs, 0);
  // A draft kept before 2.7 (Copy, Put in chat) sends nothing: the row keeps its flag (invariant 292).
  for (const action of ["copy", "chat"]) assert.ok(withSettledBrief(row(), withPendingAnswers(ws(), entry({ action }), key)).needs, action);
});

test("a sent answer clears its agent's flag even when no brief named the question; an older one or a failure does not", () => {
  const noAsk = row({ brief: { kind: "finished", source: "none", state: "open", ask: "", questionIds: [], at: new Date(clock).toISOString() } as never });
  assert.equal(withSettledBrief(noAsk, withPendingAnswers(ws(), entry(), key)).needs, null);
  assert.ok(withSettledBrief(noAsk, withPendingAnswers(ws(), entry({ action: "copy" }), key)).needs, "copied: nothing sent");
  assert.ok(withSettledBrief(noAsk, withPendingAnswers(ws(), entry({ error: "offline" }), key)).needs, "failed: still asking");
  const later = row({ ...noAsk, needs: { ...noAsk.needs!, since: new Date(clock + 60_000).toISOString() } });
  assert.ok(withSettledBrief(later, withPendingAnswers(ws(), entry(), key)).needs, "a flag raised after the answer stays");
  assert.ok(withSettledBrief(row({ ...noAsk, agentId: "helper" }), withPendingAnswers(ws(), entry(), key)).needs, "another agent's flag stays");
});

test("Activity reads the answer in flight too: the timeline gains the answer row, as the server's page will", () => {
  const rows = (w: Workspace) => activity(w).filter(r => r.number === "Q5").map(r => r.key);
  assert.deepEqual(rows(ws()), ["asked:Q5"]);
  const live = withPendingAnswers(ws(), entry(), key);
  assert.deepEqual(rows(live), rows(recorded("send")), "the same rows the worker's copy will draw");
  assert.ok(rows(live).includes("answered:Q5"));
  assert.deepEqual(rows(withPendingAnswers(ws(), entry({ error: "offline" }), key)), ["asked:Q5"], "a failure takes it back");
});

test("the server's copy settles what it has: recorded, answered or withdrawn elsewhere", () => {
  const p = entry();
  assert.deepEqual(settledAnswers(ws(), p, key), [], "still open on the server: keep it");
  assert.deepEqual(settledAnswers(recorded("send"), p, key), [key("w-acme", "Q5")], "recorded");
  assert.deepEqual(settledAnswers(ws({ questions: [{ ...question, closed: { at: new Date(clock).toISOString(), reason: "Moved on", by: null } }] }), entry({ error: "x" }), key), [key("w-acme", "Q5")], "withdrawn meanwhile: no error left to show");
});

// ---------- the client stores: one overlay for every surface ----------

function fakeClient(list: ListWorkspace[]) {
  return { rpc: async () => ({ full: true, workspaces: list, revision: 1 }) } as never;
}

test("the shared live store hides the question the moment the answer is kept, and settles from the server's copy", async () => {
  const store = createLiveStore(fakeClient([listEntry(ws()) as ListWorkspace]));
  try {
    await until(() => store.get("w-acme") !== undefined, "the first list to land");
    assert.equal(store.get("w-acme")?.questions.filter(isOpen).length, 1);
    const v = store.version();
    pending.setPendingAnswer("w-acme", "Q5", { choice: OTHER, words: typed });
    assert.ok(store.version() > v, "every subscribed surface re-renders");
    assert.equal(store.get("w-acme")?.questions.filter(isOpen).length, 0, "hidden at once, before any reply");
    assert.equal(store.all()[0].questions[0].answer?.delivery.state, "sending");
    pending.failPendingAnswer("w-acme", "Q5", "Paseo is offline");
    assert.equal(store.get("w-acme")?.questions.filter(isOpen).length, 1, "back where it was on failure");
    // The server's copy arrives with Q5 answered (another device): the kept copy has nothing left to do.
    store.accept({ ...recorded("send"), updatedAt: new Date(Date.now() + 60_000).toISOString() });
    assert.equal(pending.pendingAnswer("w-acme", "Q5"), undefined, "settled from the server's copy");
  } finally { store.stop(); pending.clearPendingAnswer("w-acme", "Q5"); }
});

// ---------- the card: hidden at once, and back with everything on failure ----------

async function card(w: Workspace, props: Record<string, unknown> = {}) {
  const client = testQueryClient();
  let r!: ReturnType<typeof create>;
  const orig = console.error; console.error = () => {};
  try { await act(() => { r = create(createElement(QueryClientProvider, { client }, createElement(QuestionBody, { workspace: w, question: w.questions[0], theme, now: clock, ...props }))); }); }
  finally { console.error = orig; }
  const all = (f: (n: Node) => boolean) => r.root.findAll(n => f(n));
  const find = (f: (n: Node) => boolean) => r.root.findAll(n => typeof n.type !== "string" && f(n))[0] ?? r.root.findAll(f)[0];
  const press = async (label: RegExp) => { const n = find(x => typeof x.props.onPress === "function" && label.test(String(x.props.accessibilityLabel ?? ""))); assert.ok(n, `a control labelled ${label}`); await act(() => { n.props.onPress(); }); };
  const type = async (text: string) => { const n = find(x => typeof x.props.onChangeText === "function"); assert.ok(n, "the answer field"); await act(() => { n.props.onChangeText(text); }); };
  const field = () => find(x => typeof x.props.onChangeText === "function")?.props.value as string | undefined;
  const texts = () => all(n => typeof n.props.children === "string" || Array.isArray(n.props.children)).flatMap(n => [n.props.children].flat()).filter((x): x is string => typeof x === "string").join(" ");
  const selected = () => all(n => n.props.accessibilityRole === "radio" && n.props["aria-checked"] === true).map(n => String(n.props.accessibilityLabel));
  const settle = () => act(async () => { await new Promise(res => setTimeout(res, 20)); });
  return { press, type, field, texts, selected, settle, unmount: () => r.unmount() };
}

test("Send hides the question before the server replies; a failure restores the pick, the words and the reason with Retry", async () => {
  rpcCalls.length = 0;
  let release!: (v: unknown) => void;
  const reply = rpc.reply;
  // The RPC hangs until released: the round trip the developer used to wait for.
  const w = ws();
  // a-failed-send-reconciles-with-the-server: a failed send reads the server's copy first; here it has no answer.
  rpc.reply = (name: string) => name === "follow.get" ? { workspace: w, revision: 1, error: null } : new Promise((_, reject) => { release = reject; });
  try {
    const c = await card(w);
    await c.press(/Something else/);
    await c.type(typed);
    await c.press(/^Send your Q5 answer/);
    // In flight: the stores read it answered (every surface drops it) while the RPC is still out.
    assert.equal(pending.pendingAnswer(w.id, "Q5")?.error, undefined, "in flight");
    assert.equal(withPendingAnswers(w, pending.pendingAnswers(), key).questions.filter(isOpen).length, 0, "hidden at once");
    c.unmount();
    release(new Error("Paseo is offline"));
    await c.settle();
    const kept = pending.pendingAnswer(w.id, "Q5");
    assert.deepEqual([kept?.choice, kept?.words, kept?.error], [OTHER, typed, "Paseo is offline"], "kept with the reason");
    assert.equal(withPendingAnswers(w, pending.pendingAnswers(), key).questions.filter(isOpen).length, 1, "open again");
    // The surface draws it again (a new mount, as Needs you does): the pick, the words, the reason and Retry.
    const back = await card(w);
    assert.equal(back.field(), typed, "the words are back in the field");
    assert.ok(back.selected().some(l => /Something else/.test(l)), "Something else is still picked");
    assert.match(back.texts(), /Not sent ·\s+Paseo is offline/);
    // Retry sends the same answer, hidden again while it goes.
    rpc.reply = (name: string) => name === "follow.get" ? { workspace: w, revision: 1, error: null } : new Promise(() => undefined);
    await back.press(/^Retry sending your Q5 answer/);
    assert.equal(pending.pendingAnswer(w.id, "Q5")?.error, undefined, "in flight again: hidden");
    assert.deepEqual(rpcCalls.filter(x => x.name === "follow.answer-question").map(x => [x.input.choice, x.input.words]).at(-1), [OTHER, typed]);
    back.unmount();
  } finally { rpc.reply = reply; pending.clearPendingAnswer(w.id, "Q5"); }
});

test("a lettered pick with a note comes back with both after a failure", async () => {
  const reply = rpc.reply;
  const w = ws();
  rpc.reply = (name: string) => name === "follow.get" ? { workspace: w, revision: 1, error: null } : Promise.reject(new Error("Timed out"));
  try {
    const c = await card(w);
    await c.press(/^B\b|Retry hourly/);
    await c.type("Only for card_declined");
    await c.press(/^Send your Q5 answer/);
    await c.settle();
    c.unmount();
    const back = await card(w);
    assert.ok(back.selected().some(l => /^B\./.test(l)), "B is still picked");
    assert.equal(back.field(), "Only for card_declined", "the note is back, open");
    back.unmount();
  } finally { rpc.reply = reply; pending.clearPendingAnswer(w.id, "Q5"); }
});

test("a confirmed answer stays hidden until the client's copy shows it, so the card never flickers back", async () => {
  const w = ws();
  try {
    const c = await card(w);
    await c.press(/^B\b|Retry hourly/);
    await c.press(/^Send your Q5 answer/);
    await c.settle();
    c.unmount();
    assert.equal(pending.pendingAnswer(w.id, "Q5")?.confirmed, true, "the reply confirmed it");
    assert.equal(withPendingAnswers(w, pending.pendingAnswers(), key).questions.filter(isOpen).length, 0, "still hidden on the old copy");
  } finally { pending.clearPendingAnswer(w.id, "Q5"); }
});

// ---------- a-failed-send-reconciles-with-the-server ----------
// 2026-12-18, the developer on a phone: answered with Something else; the worker recorded it and delivered it to the
// agent within seconds, yet Home kept a "Q<n> not sent" toast with Retry. Root cause: the answer's reply was lost on a
// flaky connection, the client called any thrown send "not sent" without asking the server, and the settle step read
// only `questions`, while a delivered answer leaves the lite list for `settledQuestions`, so nothing ever cleared it.

test("a question that left the lite list settles its failed answer", () => {
  const sent = recorded("send");
  sent.questions[0].answer!.delivery = { ...sent.questions[0].answer!.delivery, state: "sent" };
  const lite = liteHistory(listEntry(sent) as never) as unknown as ListWorkspace;
  assert.equal(lite.questions.some(q => q.id === "Q5"), false, "delivered: out of the lite list's questions");
  assert.deepEqual(settledAnswers(lite, entry({ error: "Timed out" }), key), [key("w-acme", "Q5")], "its link form settles the entry");
  assert.deepEqual(settledAnswers({ id: "w-acme", questions: [], settledQuestions: [] }, entry({ error: "Timed out" }), key), [], "nothing there: kept");
});

test("answerLanded: this answer recorded is a success, another answer or a withdrawal is moot, none is a failure", () => {
  const sent = { choice: OTHER, words: typed };
  assert.equal(answerLanded(recorded("send").questions[0], sent), "landed");
  assert.equal(answerLanded({ answer: { choice: "Something else", words: ` ${typed} ` } }, sent), "landed", "the worker's normalChoice and trim");
  assert.equal(answerLanded({ answer: { choice: "A" } }, sent), "moot");
  assert.equal(answerLanded({ answer: null, closed: { reason: "Moved on" } }, sent), "moot");
  assert.equal(answerLanded({ answer: null }, sent), "missing");
  assert.equal(answerLanded(null, sent), "missing");
});

test("a lost reply over a recorded answer is sent: no Not sent, and Retry never records it twice", async () => {
  const reply = rpc.reply;
  const w = ws();
  let server: Workspace = w;
  rpcCalls.length = 0;
  // The worker records the answer, then the reply is lost (the phone's connection dropped).
  rpc.reply = (name: string, input: unknown) => {
    if (name === "follow.get") return { workspace: server, revision: 2, error: null };
    const i = input as { choice: string; words?: string };
    if (server.questions[0].answer) return Promise.reject(new Error("Q5 is already answered."));
    server = structuredClone(w); developerAnswer(server, "Q5", i.choice, i.words, "send", clock);
    return Promise.reject(new Error("Timed out waiting for Paseo"));
  };
  try {
    const c = await card(w);
    await c.press(/Something else/);
    await c.type(typed);
    await c.press(/^Send your Q5 answer/);
    await until(async () => { await c.settle(); return pending.pendingAnswer(w.id, "Q5")?.error === undefined && rpcCalls.some(x => x.name === "follow.get"); }, "the server's copy read");
    await c.settle();
    assert.equal(pending.pendingAnswer(w.id, "Q5")?.error, undefined, "never Not sent: the server has it");
    c.unmount();
    // Retry from a stale toast: the server refuses a second record, and its copy says this answer is there: sent.
    const { sendAnswerChecked } = pending;
    const again = await sendAnswerChecked(() => Promise.reject(new Error("Q5 is already answered.")), async () => server, { workspaceId: w.id, questionId: "Q5", choice: OTHER, words: typed }, q => q.id);
    assert.equal(again, "Q5", "Retry of an answer that landed reads as sent");
    assert.equal(rpcCalls.filter(x => x.name === "follow.answer-question").length, 1, "one record, one send");
    await assert.rejects(sendAnswerChecked(() => Promise.reject(new Error("Timed out")), async () => ws({ questions: [{ ...question, answer: { ...recorded("send").questions[0].answer!, choice: "A", words: undefined } }] }),
      { workspaceId: w.id, questionId: "Q5", choice: OTHER, words: typed }, q => q.id), /Q5 is already answered/, "answered otherwise: the moot refusal callers reconcile");
    await assert.rejects(sendAnswerChecked(() => Promise.reject(new Error("Timed out")), async () => { throw new Error("offline"); },
      { workspaceId: w.id, questionId: "Q5", choice: OTHER, words: typed }, q => q.id, [0, 0]), /Timed out/, "no read at all: the failure stands");
  } finally { rpc.reply = reply; pending.clearPendingAnswer(w.id, "Q5"); }
});

test("a failure toast never shows over a settled answer, and goes once the answer settles", async () => {
  const toasts = await import("../client/toast-store");
  toasts.hosts.push(99);
  let done = false; const listeners = new Set<() => void>();
  const settled = { subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; }, done: () => done };
  const notSent = () => toasts.toastsNow().filter(t => t.message === "Q5 not sent");
  try {
    await toasts.runAction({ label: "Answer to Q5", run: () => Promise.reject(new Error("Timed out")), success: null, failure: "Q5 not sent", open: () => undefined, settled });
    assert.equal(notSent().length, 1, "a real failure shows");
    done = true; for (const l of [...listeners]) l();
    assert.equal(notSent().length, 0, "the answer settled: the toast goes by itself");
    assert.equal(listeners.size, 0, "and stops watching");
    await toasts.runAction({ label: "Answer to Q5", run: () => Promise.reject(new Error("Timed out")), success: null, failure: "Q5 not sent", open: () => undefined, settled });
    assert.equal(notSent().length, 0, "already settled when it failed: never shown");
  } finally { toasts.hosts.splice(toasts.hosts.indexOf(99), 1); for (const t of toasts.toastsNow()) toasts.dismissToast(t.id); }
});
