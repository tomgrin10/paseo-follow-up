import test from "node:test";
import assert from "node:assert/strict";
import { TelegramDecisions, type DecisionQuestion, type DecisionRoute } from "../server/telegram-decisions";
import { tempDir } from "./support/store-temp-dir";

// a-decision-asked-on-telegram-is-answered-there: a decision sent to Telegram has a button per option; a press or a
// typed letter answers it as Paseo's card does; answered or closed elsewhere, its message says so. Strings invented.

const CHAT = 5150, BOT = "4242";
const ROUTE: DecisionRoute = { chatId: CHAT, bot: BOT };
const Q: DecisionQuestion = { id: "Q7", title: "Which retry policy?", question: "The flaky upload job needs a policy before the rc.", options: [{ letter: "A", label: "Retry twice" }, { letter: "B", label: "Fail fast" }], recommend: "B" };

async function setup(t: { after(fn: () => unknown): void }, over: { bot?: string | null; answer?: (ws: string, q: string, l: string, words?: string) => Promise<void> } = {}) {
  const directory = await tempDir(t, "decisions-");
  const sent: { route: DecisionRoute; text: string; key: string; agentId: string; buttons: { text: string; data: string }[][] }[] = [];
  const edits: { chatId: number; messageId: number; text: string }[] = [];
  const answers: [string, string, string, string | undefined][] = [];
  let tokens = 0;
  const make = () => new TelegramDecisions({
    directory, bot: async () => over.bot === undefined ? BOT : over.bot,
    send: async (route, text, key, agentId, buttons) => { sent.push({ route, text, key, agentId, buttons }); return 31000 + sent.length; },
    edit: async (chatId, messageId, text) => { edits.push({ chatId, messageId, text }); },
    answer: over.answer ?? (async (ws, q, l, words) => { answers.push([ws, q, l, words]); }),
    name: async () => "acme uploads", token: () => `tok${++tokens}`,
  });
  return { d: make(), make, sent, edits, answers, directory };
}

const DECISION = "<b>acme uploads</b> needs a decision: <b>Which retry policy?</b>\n\nThe flaky upload job needs a policy before the rc.\n\nA. Retry twice\nB. Fail fast (Recommended)\n\nTap an option, or reply with its letter or your own answer.";

test("decisions: one message per question with a button per option, threaded to the agent", async t => {
  const { d, sent } = await setup(t);
  assert.equal(await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q), true);
  assert.equal(await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q), false, "once");
  assert.equal(await d.forward(ROUTE, "agent-uploads", "ws-uploads", { ...Q, id: "Q8", answer: { choice: "A" } }), false, "an answered one isn't sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, DECISION);
  assert.equal(sent[0].agentId, "agent-uploads");
  assert.deepEqual(sent[0].buttons, [[{ text: "A. Retry twice", data: "qa:tok1:A" }], [{ text: "B. Fail fast (Recommended)", data: "qa:tok1:B" }]], "the agent's pick says Recommended, as on the card");
});

test("decisions: a press answers it as the card does, once; the message keeps the question and says what was chosen", async t => {
  const { d, edits, answers } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  assert.equal(await d.press(CHAT, "qa:tok1:B"), "Sent: B. Fail fast");
  assert.equal(await d.press(CHAT, "qa:tok1:A"), "Already answered.");
  assert.deepEqual(answers, [["ws-uploads", "Q7", "B", undefined]]);
  assert.deepEqual(edits, [{ chatId: CHAT, messageId: 31001, text: DECISION.replace("Tap an option, or reply with its letter or your own answer.", "You chose <b>B. Fail fast</b>.") }]);
  assert.equal(await d.press(CHAT + 1, "qa:tok1:A"), null, "another chat's press does nothing");
  assert.equal(await d.press(CHAT, "qa:tok1:Z"), null, "not an option");
});

test("decisions: a typed letter answers the decision it replies to, or the chat's only open one; anything else is a message", async t => {
  const { d, answers } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  assert.equal(await d.claims(CHAT, null, "ship it"), false);
  assert.equal(await d.claims(CHAT, null, "c"), false, "not an option");
  assert.equal(await d.claims(CHAT, 777, "a"), false, "a reply to another message");
  assert.equal(await d.claims(CHAT, null, " a. "), true, "the only open one");
  assert.equal(await d.claims(CHAT, 31001, "B)"), true);
  assert.equal(await d.claims(CHAT, 31001, "neither, wait for the infra fix"), true, "any reply to it is an answer");
  assert.equal(await d.typed(CHAT, 31001, "b"), null);
  assert.deepEqual(answers, [["ws-uploads", "Q7", "B", undefined]]);
  assert.equal(await d.claims(CHAT, null, "a"), false, "answered: nothing open");
});

test("decisions: a reply in the developer's own words records Something else with them; a wrong letter gets a hint", async t => {
  const { d, edits, answers } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  assert.equal(await d.typed(CHAT, 31001, "z"), "That isn't one of its options (A, B). Reply with one of them, or with your own answer.");
  assert.deepEqual(answers, []);
  assert.equal(await d.typed(CHAT, 31001, "neither, wait for the infra fix"), null);
  assert.deepEqual(answers, [["ws-uploads", "Q7", "other", "neither, wait for the infra fix"]]);
  assert.equal(edits.at(-1)!.text.split("\n").at(-1), "You answered: <i>neither, wait for the infra fix</i>");
});

test("decisions: with two open, a bare letter answers neither and the bot asks which; a reply to one answers that one", async t => {
  const { d, answers } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", { ...Q, id: "Q9" });
  assert.equal(await d.claims(CHAT, null, "a"), true, "a letter of an open decision is never a message to an agent");
  assert.equal(await d.typed(CHAT, null, "a"), "Two decisions are open here. Reply to the one you're answering.");
  assert.deepEqual(answers, [], "neither is answered");
  assert.equal(await d.claims(CHAT, null, "ship it"), false, "free text without a reply stays a message");
  assert.equal(await d.claims(CHAT, 31002, "a"), true);
  assert.equal(await d.typed(CHAT, 31002, "a"), null);
  assert.deepEqual(answers, [["ws-uploads", "Q9", "A", undefined]]);
});

test("decisions: answered or closed in Paseo, the message says so once and loses its buttons", async t => {
  const { d, edits } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", { ...Q, id: "Q8" });
  await d.questionsChanged([{ id: "ws-uploads", questions: [Q, { ...Q, id: "Q8" }] }]);
  assert.equal(edits.length, 0, "still open");
  const changed = [{ id: "ws-uploads", questions: [{ ...Q, answer: { choice: "A" } }, { ...Q, id: "Q8", closed: { reason: "no longer needed" } }] }];
  await d.questionsChanged(changed);
  await d.questionsChanged(changed);
  assert.deepEqual(edits.map(e => [e.messageId, e.text.split("\n").at(-1)]), [[31001, "Answered in Paseo: <b>A. Retry twice</b>."], [31002, "Closed in Paseo."]]);
  assert.equal(await d.press(CHAT, "qa:tok1:B"), "Already answered.");
});

test("decisions: a refused answer (already answered in Paseo) records nothing twice; another bot answers nothing", async t => {
  const refused = await setup(t, { answer: async () => { throw new Error("Q7 is already answered."); } });
  await refused.d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  assert.equal(await refused.d.press(CHAT, "qa:tok1:A"), "Already answered.");
  assert.equal(refused.edits.length, 0, "the store's change updates it, with what Paseo recorded");
  const other = await setup(t);
  await other.d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  const later = new TelegramDecisions({ directory: other.directory, bot: async () => "9999", send: async () => 1, edit: async () => undefined, answer: async (ws, q, l, words) => { other.answers.push([ws, q, l, words]); }, name: async () => "x" });
  assert.equal(await later.press(CHAT, "qa:tok1:A"), null);
  assert.deepEqual(other.answers, []);
});

test("decisions: a restart keeps what was sent, so a press after it still answers", async t => {
  const { d, make, answers } = await setup(t);
  await d.forward(ROUTE, "agent-uploads", "ws-uploads", Q);
  assert.equal(await make().press(CHAT, "qa:tok1:A"), "Sent: A. Retry twice");
  assert.deepEqual(answers, [["ws-uploads", "Q7", "A", undefined]]);
});
