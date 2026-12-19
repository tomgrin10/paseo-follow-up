import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { dispositionLine } from "../shared/agent-text.mjs";
import { developerAsk, developerText, disposingCall, openWork, pickDisposition, promisesLater, DISPOSITION_MAX } from "../shared/turn-checks.mjs";
import { messageSender } from "../shared/message-sender";
import { updateObligation } from "../server/obligations";
import { NOT_A_STOP } from "../shared/landed-closes";
import { featureById, featureOn } from "../shared/features.mjs";
import { obligationRpc, setAgentSettingRpc, syncWorkspaceRpc } from "../shared/contracts";
import { parseAgentSettings, turnDispositionSettings } from "../shared/agent-settings";
import { RPC_TOOLS } from "../server/agent-parity";
import { fixture, WS } from "./support/outside-hook";
import { workspace } from "./fixtures";

// every-developer-turn-has-a-disposition (invariant 987, design cause 9, Layer A replay of the P1a ledger shapes): a developer's
// request ends its turn as a task or as "answered in this turn". Asks died when they were acknowledged in chat and never
// recorded, or handed to another agent with no task. The Stop hook names one such turn once, and one call clears it.
// a-disposition-is-asked-once (987.2): never twice for one turn, never re-armed. Fictional data only.

const TASK = "c0ffee11-2222-4333-8444-555566667777";
const REQUEST = "add a retry button to the export screen so a failed upload can be sent again";
const lineIn = (out: string) => /\(turn ([0-9a-f]{4})\)/.exec(out)?.[1] ?? null;

async function hook(t: { after(fn: () => unknown): void }, opts: { on?: boolean; dry?: boolean; tasks?: string[] } = {}) {
  const f = await fixture(t);
  await writeFile(join(f.directory, "scopes.json"), JSON.stringify({ version: 1, agents: { a1: { role: "main", workspaceId: WS } }, ...(opts.on === false ? {} : { dispositions: opts.dry ? "dry-run" : true }), ...(opts.tasks ? { tasks: { [WS]: opts.tasks } } : {}) }));
  const turn = async (prompt: string, calls: [string, object][] = [], reply?: string) => {
    await f.fire({ hook_event_name: "UserPromptSubmit", prompt });
    for (const [tool_name, tool_input] of calls) await f.fire({ hook_event_name: "PostToolUse", tool_name, tool_input });
    return f.fire({ hook_event_name: "Stop", stop_hook_active: false, ...(reply ? { last_assistant_message: reply } : {}) });
  };
  const pending = async () => JSON.parse(await readFile(join(f.directory, "hook-state", "dispositions-a1.json"), "utf8").catch(() => "{}")).pending ?? [];
  const shadow = async () => (await readFile(join(f.directory, "turn-dispositions.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l));
  return { ...f, turn, pending, shadow };
}

test("Layer A: a developer request turn with no task call gets one disposition line", async t => {
  const f = await hook(t);
  const out = await f.turn(REQUEST, [["Read", { file_path: "app.txt" }]]);
  const id = lineIn(out);
  assert.ok(id, `no disposition line in: ${out}`);
  assert.ok(out.includes("follow_update_obligation") && out.includes(`fromTurn "${id}"`), "names the task call with the turn");
  assert.ok(out.includes("follow_sync_workspace") && out.includes(`answered "${id}"`), "and the one-call answered clear");
  assert.deepEqual((await f.pending()).map((p: { turn: string }) => p.turn), [id], "kept for the compaction check (S3)");
});

test("a request handed to another agent without a task id still needs a disposition; with one it has it", async t => {
  const brief = (text: string) => ["Bash", { command: `paseo run --title "Export retry" "${text}"` }] as [string, object];
  const without = await hook(t, { tasks: [TASK.slice(0, 8)] });
  assert.ok(lineIn(await without.turn(REQUEST, [brief("Build the export retry button.")])), "an untracked hand-off");
  const withId = await hook(t, { tasks: [TASK.slice(0, 8)] });
  assert.equal(lineIn(await withId.turn(REQUEST, [brief(`Task ${TASK.slice(0, 8)}: build the export retry button.`)])), null);
});

test("the skips: acks, status questions, a Needs-you Done click, recorded answers and other senders get no line", async t => {
  const f = await hook(t);
  for (const prompt of [
    "thanks, looks good",
    "ok",
    "is the export job still running?",
    "what do you think of the second layout",
    "Done: Approve the staging deploy for the export screen",
    "Follow-up answer Q12 (Which export format?): B — CSV",
    "Follow-up batch b-1234\n\nFix the failing lint check on #41.",
    "From the developer via the Assistant: thanks",
    `<paseo-system kind="agent-message" source-agent-id="agent-2" source-agent-title="Builder">Please merge #41.</paseo-system>`,
  ]) assert.equal(lineIn(await f.turn(prompt)), null, prompt);
});

test("a turn that already recorded or asked something needs no line", async t => {
  for (const call of [
    ["mcp__paseo__follow_update_obligation", { title: "Export retry button", status: "pending" }],
    ["mcp__paseo__follow_ask_question", { title: "Retry", question: "Retry once or three times?", options: ["Once", "Three times"] }],
    ["mcp__paseo__follow_note_question", { id: "Q3", note: "the retry button" }],
    ["mcp__paseo__follow_run_action", { action: "update_obligation", args: { id: "t1", status: "working" } }],
    ["mcp__paseo__follow_sync_workspace", { summary: "Answered the retry question", answered: "this" }],
  ] as [string, object][]) {
    const f = await hook(t);
    assert.equal(lineIn(await f.turn(REQUEST, [call])), null, call[0]);
  }
});

test("a-disposition-is-asked-once: one line per turn, never again for it; the next request gets its own", async t => {
  const f = await hook(t);
  const first = lineIn(await f.turn(REQUEST));
  assert.ok(first);
  // The continuation the line caused ends with a second Stop: nothing more is said for that turn.
  assert.equal(lineIn(await f.fire({ hook_event_name: "Stop", stop_hook_active: true })), null);
  assert.equal(lineIn(await f.fire({ hook_event_name: "Stop", stop_hook_active: false })), null);
  const second = lineIn(await f.turn("rename the export button to Download and keep the old label in the tooltip"));
  assert.ok(second && second !== first);
  assert.equal((await f.pending()).length, 2);
});

test("one call clears it for good: sync_workspace answered, or update_obligation naming the turn", async t => {
  const a = await hook(t);
  const id = lineIn(await a.turn(REQUEST))!;
  await a.fire({ hook_event_name: "PostToolUse", tool_name: "mcp__paseo__follow_sync_workspace", tool_input: { summary: "Answered in the turn", answered: id } });
  assert.deepEqual(await a.pending(), []);
  const b = await hook(t);
  const id2 = lineIn(await b.turn(REQUEST))!;
  await b.fire({ hook_event_name: "PostToolUse", tool_name: "mcp__paseo__follow_update_obligation", tool_input: { title: "Export retry button", status: "pending", fromTurn: id2 } });
  assert.deepEqual(await b.pending(), []);
});

test("off switch: without the feature the hook says nothing about dispositions", async t => {
  const f = await hook(t, { on: false });
  assert.equal(lineIn(await f.turn(REQUEST)), null);
  assert.deepEqual(await f.pending(), []);
});

test("the line never reads as an order to halt, and names both ways out", () => {
  const text = dispositionLine("14:02", "3f2a");
  assert.doesNotMatch(text, NOT_A_STOP);
  assert.match(text, /update_obligation/);
  assert.match(text, /sync_workspace/);
  assert.match(text, /3f2a/);
});

test("developerText agrees with messageSender on who wrote it", () => {
  for (const s of [
    "fix the date picker",
    "From the developer via the Assistant: fix the date picker",
    "Follow-up answer Q4 (Which cache?): B",
    "Follow-up batch b-9 \n\nfix lint",
    "Stop hook feedback:\nSilently complete this workspace's sidebar bookkeeping",
    `<paseo-system kind="agent-message" source-agent-id="x" source-agent-title="Builder">hi</paseo-system>`,
    `<paseo-system>scheduled check</paseo-system>`,
    "<system-reminder>note</system-reminder>",
    `fix the date picker\n\n<paseo-message kind="user-message" message-id="m1" length="19"/>`,
    `Please merge #4.\n\n<paseo-message kind="agent-message" source-agent-id="x" message-id="m2" length="16"/>`,
  ]) {
    const sender = messageSender(s);
    assert.equal(developerText(s) !== null, sender.kind === "developer" || sender.kind === "overseer-forward", s);
  }
});

test("developerAsk: requests ask; acks, short questions and opinion questions don't", () => {
  for (const s of ["add a dark mode toggle to settings", "can you make the export run nightly?", "please rename the tab", "Change 20 to 25", "the sidebar flickers every time I switch workspaces and it is getting annoying, it should stay still"]) assert.equal(developerAsk(s).ask, true, s);
  for (const s of ["thanks!", "looks great", "all good?", "how is the new build doing?", "what do you think?", "Done: Approve the deploy", "ok go"]) assert.equal(developerAsk(s).ask, false, s);
});

test("disposingCall: task writes, asks and hand-offs that name an open task", () => {
  const tasks = [TASK.slice(0, 8)];
  assert.equal(disposingCall("mcp__paseo__follow_update_obligation", { status: "pending", title: "x" }, tasks), true);
  assert.equal(disposingCall("mcp__paseo__follow_ask_question", { question: "x" }, tasks), true);
  assert.equal(disposingCall("Bash", { command: `paseo send a2 "task ${tasks[0]}: go"` }, tasks), true);
  assert.equal(disposingCall("Bash", { command: `paseo send a2 "go"` }, tasks), false);
  assert.equal(disposingCall("Bash", { command: `paseo send a2 "go"` }, null), true, "no open-task list (Hand-offs link their task off): any hand-off");
  assert.equal(disposingCall("Read", { file_path: "a" }, tasks), false);
  assert.equal(disposingCall("mcp__paseo__follow_sync_workspace", { summary: "x" }, tasks), false, "a plain sync is not a disposition");
});

test("pickDisposition keeps a short pending list and drops what a call cleared", () => {
  let p = pickDisposition({ pending: [] }, { add: { turn: "aaaa", at: "2026-01-02T10:00:00.000Z", words: "x" } }, Date.parse("2026-01-02T10:00:00Z"));
  for (let i = 0; i < DISPOSITION_MAX + 3; i++) p = pickDisposition(p, { add: { turn: i.toString(16).padStart(4, "0"), at: "2026-01-02T10:00:00.000Z", words: "x" } }, Date.parse("2026-01-02T10:00:00Z"));
  assert.equal(p.pending.length, DISPOSITION_MAX);
  const cleared = pickDisposition(p, { clear: p.pending[0].turn }, Date.parse("2026-01-02T10:00:00Z"));
  assert.equal(cleared.pending.length, DISPOSITION_MAX - 1);
  assert.equal(pickDisposition(p, {}, Date.parse("2026-02-02T10:00:00Z")).pending.length, 0, "a week old: dropped");
});

test("one ask, one task: a second developer turn on a task says so in the reply", () => {
  const w = workspace();
  const out: { secondAsk?: string } = {};
  const task = updateObligation(w, { title: "Export retry button", status: "pending", fromTurn: "aaaa" }, out);
  assert.deepEqual(task.turns, ["aaaa"]);
  assert.equal(out.secondAsk, undefined);
  updateObligation(w, { id: task.id, status: "pending", fromTurn: "aaaa" }, out);
  assert.equal(out.secondAsk, undefined, "the same turn again is the same ask");
  updateObligation(w, { id: task.id, status: "pending", fromTurn: "bbbb" }, out);
  assert.equal(out.secondAsk, "Export retry button");
  assert.deepEqual(task.turns, ["aaaa", "bbbb"]);
});

test("the contracts carry the clear and the source turn, and the switch is an agent tool", () => {
  assert.ok(syncWorkspaceRpc.input.safeParse({ agentId: "a1", summary: "x", answered: "3f2a" }).success);
  assert.ok(!syncWorkspaceRpc.input.safeParse({ agentId: "a1", summary: "x", answered: "not a turn" }).success);
  assert.ok(obligationRpc.input.safeParse({ agentId: "a1", status: "pending", title: "x", fromTurn: "3f2a" }).success);
  const feature = featureById("turn-dispositions");
  assert.ok(feature && feature.field === "enable_turn_dispositions" && feature.store === "agents");
  assert.equal(featureOn("turn-dispositions", {}), true, "on unless turned off");
  assert.equal(featureOn("turn-dispositions", { enable_turn_dispositions: false }), false);
  assert.ok(RPC_TOOLS.some(r => r.name === "set_feature"), "set_feature turns it off (agent parity)");
});

test("dry run (the default): the agent hears nothing; the turn goes to the shadow log with what it left open, and stays pending", async t => {
  const f = await hook(t, { dry: true });
  const out = await f.turn(REQUEST, [["Bash", { command: "npm test", run_in_background: true }]], "Tests are running; I\u2019ll open the PR once they pass.");
  assert.equal(lineIn(out), null, `dry run said something: ${out}`);
  assert.ok(!/"decision"\s*:\s*"block"/.test(out), "and holds no turn");
  const rows = await f.shadow();
  assert.equal(rows.length, 1);
  assert.match(rows[0].turn, /^[0-9a-f]{4}$/);
  assert.deepEqual(rows[0].open, ["background", "promise"]);
  assert.ok(rows[0].line.includes(`(turn ${rows[0].turn})`), "logs the line it would have said");
  assert.deepEqual((await f.pending()).map((p: { turn: string }) => p.turn), [rows[0].turn], "the compaction check still reads it");
  await f.turn(REQUEST);
  assert.equal((await f.shadow()).length, 2, "the next request is its own row");
});

test("dry run logs a turn once and nothing for a disposed one", async t => {
  const f = await hook(t, { dry: true });
  await f.turn(REQUEST, [["mcp__paseo__follow_update_obligation", { status: "pending", title: "Retry button" }]]);
  assert.equal((await f.shadow()).length, 0);
  await f.fire({ hook_event_name: "Stop", stop_hook_active: false });
  assert.equal((await f.shadow()).length, 0);
});

test("openWork and promisesLater name what a turn leaves open", () => {
  assert.equal(openWork("Bash", { command: "npm test", run_in_background: true }), "background");
  assert.equal(openWork("Bash", { command: "gh pr create --draft" }), "pr");
  assert.equal(openWork("mcp__paseo__create_schedule", {}), "scheduled");
  assert.equal(openWork("AskUserQuestion", { questions: [] }), "asked");
  assert.equal(openWork("Read", { file_path: "a.txt" }), null);
  assert.ok(promisesLater("I will ship it in the next beta."));
  assert.ok(!promisesLater("Done: the button is in."));
});

test("the dry run is on by default and set_agent_setting turns it off (agent parity)", () => {
  assert.equal(turnDispositionSettings(undefined).dryRun, true);
  assert.equal(turnDispositionSettings(parseAgentSettings({ version: 1, roles: {}, turn_dispositions: { dry_run: false } }).file.turn_dispositions).dryRun, false);
  assert.ok(setAgentSettingRpc.input.safeParse({ turn_dispositions: { dry_run: false } }).success);
  assert.ok(!setAgentSettingRpc.input.safeParse({ turn_dispositions: { line: true } }).success);
});
