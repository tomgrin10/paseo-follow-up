import test from "node:test";
import assert from "node:assert/strict";
import { BY_VOICE, onBehalfOf } from "../shared/actor";
import { briefSchema, type Brief } from "../shared/brief";
import { answerMessage, parseAnswerMessage, questionSchema, type Question } from "../shared/questions";
import { spokenWay } from "../shared/spoken-decisions";
import { Engine } from "../server/engine";
import { askOf, SpokenDecisions } from "../server/spoken-decisions";
import { workspace } from "./fixtures";
import { Store } from "../server/store";
import { tempDir, testStore } from "./support/store-temp-dir";

// a-spoken-answer-allows-nothing: which asks an answer by voice may settle, and how it is recorded. Invented data only.
const NOW = Date.parse("2026-12-20T10:00:00.000Z"), R = "receipt-0000000000000001";
const ask = (over: Partial<Question> = {}): Question => questionSchema.parse({ id: "Q1", title: "Report format", question: "Which format should the report have?", options: [{ letter: "A", label: "CSV", consequence: "Opens everywhere." }, { letter: "B", label: "Excel" }], recommend: "A", askedBy: "moss", askedAt: "2026-12-19T10:00:00.000Z", mode: "work-around", ...over });
const card = (over: Partial<Brief> = {}): Brief => briefSchema.parse({ id: "brief:1", source: "agent", kind: "decision", ask: "How many pots for the shelf?", sourceLine: null, at: "2026-12-20T09:00:00.000Z", ...over });
const way = (over: Partial<Question>) => spokenWay({ kind: "question", q: { ...ask(), ...over } as Question, now: NOW });

test("only a plain question can be answered aloud", () => {
  assert.equal(way({}), "voice"); assert.equal(way({ options: [] }), "voice"); assert.equal(way({ background: "Two shelves.", links: [{ url: "https://example.com/a" }] as never, later: { until: "2026-12-20T09:00:00.000Z", at: "2026-12-19T09:00:00.000Z", by: null } }), "voice", "one that came back");
  const option = { letter: "A", label: "Go" };
  for (const [what, over] of Object.entries({
    "a start on it": { plans: [{}] }, "an action on it": { acts: [{ tool: "merge_pr" }] }, "a step on a pull request": { acts: [{ tool: "pr_step" }] }, "a text to send": { text: "Dear Dana" }, "waits for something done": { awaits: { verb: "merge", targets: [] } },
    "one of several cards": { together: { cards: ["Q1"] } }, "another plugin's": { id: "Progress Q1", outside: { plugin: "Progress", ownId: "1", answeredThere: null, comeback: false } }, "an option that starts": { options: [{ ...option, starts: "ab" }] }, "one that sends": { options: [{ ...option, sends: { to: "Dana", text: "Hi" } }] },
    "a standing yes": { options: [{ ...option, always: "Always here" }] }, "an option with something new": { options: [{ ...option, wipes: true }] }, "a question with something new": { deploys: "now" }, "answered": { answer: {} }, "closed": { closed: {} }, "put off": { later: { until: "2026-12-21T09:00:00.000Z", at: "", by: null } },
  })) assert.equal(way(over as never), "assistant", what);
  for (const over of [{ need: "action" }, { command: "acme login" }, { running: { terminal: "t", at: "" } }]) assert.equal(way(over as never), "computer");
});
test("only an agent's own open ask without a stored question can be replied to aloud", () => {
  const of = (over: Partial<Brief>) => spokenWay({ kind: "ask", b: { ...card(), ...over } });
  assert.equal(of({}), "voice"); assert.equal(of({ kind: "review" }), "voice");
  const d = { id: "D1", question: "Clay?", options: [], recommend: null, chosen: null, words: null };
  for (const over of [{ questionIds: ["Q1"] }, { source: "followup" }, { kind: "error" }, { kind: "permission" }, { kind: "paused" }, { text: "Dear Dana" }, { mono: "rm" }, { decisions: [d, d] }]) assert.equal(of(over as never), "assistant", JSON.stringify(over));
  for (const over of [{ kind: "action" }, { command: "acme login" }]) assert.equal(of(over as never), "computer");
});
test("the mark changes with everything that is read out", () => {
  const mark = (over: Partial<Question>, workspaceId = "w") => askOf({ workspaceId, q: { ...ask(), ...over } as Question }).mark, all = [mark({}), mark({}, "x"), mark({ id: "Q2" }), mark({ title: "Other" }), mark({ question: "Which one?" }), mark({ recommend: "B" }), mark({ background: "Dana reads it." }), mark({ options: [] }),
    mark({ options: [{ letter: "A", label: "CSV" }, { letter: "B", label: "Excel" }] }), mark({ options: [{ letter: "A", label: "Excel" }, { letter: "B", label: "CSV", consequence: "Opens everywhere." }] })];
  assert.equal(new Set(all).size, all.length); assert.equal(mark({ big: "yes", askedAt: "2026-12-01T00:00:00.000Z" }), mark({}));
});

/** The real engine over one workspace, and a stand-in for the voice plugin. */
async function setup(t: test.TestContext, q = ask()) {
  const store = testStore(Store, await tempDir(t, "follow-aloud-")); await store.mutate(s => { s.workspaces.push(workspace({ id: "w", mainAgentId: "moss", questions: [structuredClone(q)] })); });
  const engine = new Engine(store, {} as never, {} as never, () => NOW);
  const x = { vouches: true as boolean | "gone", asked: [] as unknown[], later: true, before: async () => {} };
  const spoken = new SpokenDecisions({ now: () => NOW, home: async () => ({ state: await store.snapshot(), rows: [], model: { groups: [] }, assistant: null }), brief: async () => null, titleOf: () => null, later: async () => x.later,
    call: async (_p, _m, input) => { x.asked.push(input); return x.vouches === "gone" ? { status: "unknown" } : { status: "ok", value: { v: 1, counts: x.vouches } }; },
    answer: async (w, id, choice, words, actor, images, s) => { await x.before(); return engine.answer(w, id, choice, words, "send", actor, images, undefined, undefined, undefined, s); }, reply: async () => { throw new Error("not here"); } });
  engine.laterAnswers = async () => x.later;
  const now = async () => (await store.snapshot()).workspaces[0]!.questions[0]!;
  const say = (pick: string, words = "", over: object = {}) => spoken.answer({ v: 1, receipt: R, ref: askOf({ workspaceId: "w", q }).ref, mark: askOf({ workspaceId: "w", q }).mark, pick, words, ...over });
  return { x, store, now, say };
}
test("a pick is recorded once, as said by voice and never as the developer's press", async t => {
  const { x, now, say } = await setup(t);
  assert.deepEqual(await say("B", "the Excel one"), { result: "recorded" });
  const { answer, spoken } = await now(); assert.equal(answer!.choice, "B"); assert.equal(answer!.words, "the Excel one"); assert.equal(answer!.by, "agent"); assert.equal(answer!.agentId, "voice"); assert.equal(spoken!.receipt, R);
  const id = answer!.delivery.messageId;
  assert.deepEqual(await say("B", "the Excel one"), { result: "recorded", again: true }); assert.deepEqual(await say("A"), { result: "other-content" });
  assert.deepEqual(await say("A", "", { receipt: "receipt-0000000000000002" }), { result: "gone" }); assert.equal((await now()).answer!.delivery.messageId, id); assert.equal((await now()).answer!.choice, "B");
  assert.equal(x.asked.length, 4, "asked back each time"); assert.deepEqual(x.asked[0], { v: 1, agent: "follow-up", message: R, text: JSON.stringify(["decide", 1, R, '["question","w","Q1"]', askOf({ workspaceId: "w", q: ask() }).mark, "B", "the Excel one"]) });
});
test("nothing is recorded that the voice plugin doesn't vouch for", async t => {
  const { x, now, say } = await setup(t);
  for (const v of [false, "gone"] as const) { x.vouches = v; assert.deepEqual(await say("A"), { result: "not-vouched" }); }
  assert.equal((await now()).answer, null);
});
test("nothing is recorded on a question that changed, closed or got a start since it was read out, not even in the last moment", async t => {
  for (const [change, result] of [[(q: Question) => { q.options[0]!.label = "Paper"; }, "changed"], [(q: Question) => { q.closed = { at: "", reason: "Superseded by Q2.", by: null }; }, "gone"], [(q: Question) => { q.acts = [{ tool: "merge_pr" }]; }, "not-by-voice"]] as const) for (const late of [false, true]) {
    const { x, store, now, say } = await setup(t), make = () => store.mutateWorkspace("w", w => { change(w.questions[0]!); }) as Promise<never>;
    if (late) x.before = make; else await make();
    assert.deepEqual(await say("A"), { result }); assert.equal((await now()).answer, null); assert.equal((await now()).spoken, undefined);
  }
});
test("own words, words that only name the pick, long words, and a pick that isn't there", async t => {
  const a = await setup(t); assert.deepEqual(await a.say("", "a paper one"), { result: "recorded" }); assert.equal((await a.now()).answer!.choice, "other"); assert.equal((await a.now()).answer!.words, "a paper one");
  for (const words of ["B", "Option B.", "Excel!", ""]) { const b = await setup(t); await b.say("B", words); assert.equal((await b.now()).answer!.words, undefined, words); }
  const c = await setup(t); assert.deepEqual(await c.say("C"), { result: "no-such-pick" }); assert.deepEqual(await c.say(""), { result: "no-such-pick" }); assert.equal((await c.now()).answer, null);
  const long = "water it ".repeat(100).trim(), d = await setup(t, ask({ options: [] })); await d.say("", long); assert.equal((await d.now()).answer!.words, long); questionSchema.parse(await d.now());
});
test("later keeps the question, and nothing goes to the agent", async t => {
  const { x, now, say } = await setup(t); x.later = false; assert.deepEqual(await say("later"), { result: "no-later" });
  x.later = true; const r = await say("later", "in 2 hours"); assert.equal(r.result, "recorded"); assert.equal((await now()).answer, null); assert.equal((await now()).later!.until, "2026-12-20T12:00:00.000Z"); assert.equal(r.until, "2026-12-20T12:00:00.000Z");
});
test("the agent reads that it was said by voice and allows no step, and the chat still draws the answer", () => {
  const q = ask({ answer: { choice: "B", words: "for Dana", at: "", by: "agent", agentId: "voice", agentTitle: "Paseo by voice", delivery: { state: "sending", to: null, messageId: null, at: "", reason: null } } }), text = answerMessage(q, "B", "for Dana");
  assert.match(text, /\nAnswered by Paseo by voice \(agent voice\) for the developer\.\nThey said it by voice\. It answers this question and allows no step, such as a merge\.$/);
  assert.equal(onBehalfOf(text)!.agentId, "voice"); assert.deepEqual(parseAnswerMessage(text), { id: "Q1", title: "Report format", choice: "B", label: "Excel", words: "for Dana" });
  assert.deepEqual(parseAnswerMessage(answerMessage(q, "B", BY_VOICE))!.words, BY_VOICE, "words that read like that line stay words");
});
