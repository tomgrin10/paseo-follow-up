/**
 * Issue #928, 2026-12-17: a question was open on the agent's card, the developer asked something else, the agent
 * answered, and the Stop hook kept the turn going ("Q1 is still open: if their message answered it, call
 * record_answer"). The agent's reply to that check became the turn's last message, so Paseo showed it and folded the
 * real answer under "View turn details", on every message until the question was answered, even when the agent had
 * linked Q1 with needs_you. The hook can't tell "didn't answer" from "forgot to record", so a turn-end check for it
 * fires every time. The open ask is said at the turn's start instead (UserPromptSubmit, the worker's
 * `hook-state/asks-<agent>.json`), where the agent decides in the same reply and nothing continues the turn.
 * Fictional data only.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openAskLine } from "../shared/agent-text.mjs";
import { turnEndDecision, developerPrompt } from "../shared/turn-checks.mjs";
import { RepliedOpen } from "../server/replied-open";
import { fixture } from "./support/outside-hook";
import { tempDir } from "./support/store-temp-dir";

const words = (dir: string, ids: string[]) => writeFile(join(dir, "hook-state", "asks-a1.json"), JSON.stringify({ at: Date.now(), ids }));
const replied = (dir: string, ids: string[]) => writeFile(join(dir, "hook-state", "replied-a1.json"), JSON.stringify({ at: Date.now(), ids }));

test("#928: a words-only turn that leaves an open question open ends without a continuation", async t => {
  const f = await fixture(t);
  await f.scopes(null, null);
  await words(f.directory, ["Q1"]);
  await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "unrelated: why does the importer skip blank rows?" });
  await replied(f.directory, ["Q1"]);
  assert.equal(await f.fire({ hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Blank rows are filtered in parseRows." }), "",
    "the agent's answer stays the turn's last message");
});

test("#928: the same with needs_you linking the open question", async t => {
  const f = await fixture(t);
  await f.scopes(null, null);
  await words(f.directory, ["Q1"]);
  await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "unrelated: rename the staging banner" });
  await replied(f.directory, ["Q1"]);
  await writeFile(join(f.directory, "hook-state", "needs-you-a1.json"), JSON.stringify({ at: Date.now() + 1000 }));
  assert.equal(await f.fire({ hook_event_name: "Stop", stop_hook_active: false }), "");
});

test("the open ask is named at the turn's start, for the developer's words only", async t => {
  const f = await fixture(t);
  await f.scopes(null, null);
  await words(f.directory, ["Q1"]);
  const said = await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "unrelated: why does the importer skip blank rows?" });
  assert.ok(said.includes(openAskLine(["Q1"]).replace("record_answer", "follow_record_answer")), said);
  for (const prompt of ["Follow-up answer Q1 (Which bucket?): B — The shared one", "Follow-up batch b-acme-1\n\nFix the lint", "Done.\n<paseo-message kind=\"agent-message\" source-agent-id=\"x\" length=\"5\"/>"]) {
    assert.ok(!(await f.fire({ hook_event_name: "UserPromptSubmit", prompt })).includes("still open"), prompt);
  }
  await words(f.directory, []);
  assert.ok(!(await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "carry on" })).includes("still open"), "nothing open, nothing said");
});

test("the line: short, names the ask, and says to just answer when the words didn't answer it", () => {
  assert.equal(openAskLine(["Q1"]), "Q1 on your card is still open. If the developer's message answers it, call record_answer; if not, just answer the message.");
  assert.equal(openAskLine(["Q1", "Q2"]), "Q1 and Q2 on your card are still open. If the developer's message answers them, call record_answer; if not, just answer the message.");
  assert.equal(openAskLine(["card"]), "Your card is still open. If the developer's message answers it, call record_answer with id \"card\"; if not, just answer the message.");
  assert.ok(openAskLine(["Q1"]).length < 140);
  assert.equal(developerPrompt("why does the importer skip blank rows?"), true);
  assert.equal(developerPrompt("From the developer via the Assistant: ship it"), true);
  assert.equal(developerPrompt("Follow-up answer Q1: A"), false);
  assert.equal(developerPrompt("x\n<paseo-message kind=\"agent-message\" length=\"1\"/>"), false);
  assert.equal(developerPrompt("<paseo-system>schedule</paseo-system>"), false);
});

test("the hook's turn end never names an open question; the event path still does (no turn start to say it at)", () => {
  const base = { role: "main" as const, root: true, nudgeOn: true, changed: false, synced: false, needsYouCalled: false, askedElsewhere: false, bookkeeping: false, due: [], receipt: {}, now: 1 };
  const hook = turnEndDecision({ ...base, trigger: "hook", stillOpen: ["Q1"] });
  assert.deepEqual(hook.stillOpen, []); assert.equal(hook.any, false);
  assert.equal(turnEndDecision({ ...base, trigger: "hook", stillOpen: ["card"] }).nudge, true, "a stale card is still a changed report (Q235)");
  assert.deepEqual(turnEndDecision({ ...base, trigger: "event", developerTurn: true, stillOpen: ["Q1"] }).stillOpen, ["Q1"]);
});

test("the worker keeps the asks note: written when the card asks, pruned as its questions settle", async t => {
  const dir = await tempDir(t, "asks-");
  const n = new RepliedOpen(dir, () => 5, "asks");
  await n.note("a1", ["Q1", "Q2"], [{ id: "Q1" }, { id: "Q2", answer: { choice: "A" } }]);
  const file = join(dir, "hook-state", "asks-a1.json");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).ids, ["Q1"]);
  await n.prune([{ mainAgentId: "a1", questions: [{ id: "Q1", closed: { dismissed: true } }] }]);
  await assert.rejects(readFile(file, "utf8"), /ENOENT/);
  // A note left by an earlier worker (a reload) still goes when the card settles.
  await writeFile(file, JSON.stringify({ at: 1, ids: ["card"] }));
  await new RepliedOpen(dir, () => 5, "asks").note("a1", [], []);
  await assert.rejects(readFile(file, "utf8"), /ENOENT/);
});

test("the turn-start line is said only to a session that can call record_answer (invariant 921)", async t => {
  const f = await fixture(t);
  await f.scopes(null, null);
  await words(f.directory, ["Q1"]);
  await writeFile(join(f.directory, "hook-state", "tools-a1.json"), JSON.stringify({ byRole: { main: ["sync_workspace", "needs_you"] }, told: ["main"] }));
  assert.ok(!(await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "unrelated: rename the staging banner" })).includes("still open"));
  await writeFile(join(f.directory, "hook-state", "tools-a1.json"), JSON.stringify({ byRole: { main: ["sync_workspace", "needs_you", "record_answer"] }, told: ["main"] }));
  assert.ok((await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "unrelated: rename the staging banner" })).includes("Q1 on your card is still open"));
});
