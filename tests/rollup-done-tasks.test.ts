import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { coordinatorsDone } from "../shared/coordination";
import { promptDone, turnEndDecision } from "../shared/turn-checks.mjs";
import { NOT_A_STOP } from "../shared/landed-closes";
import { firstRunStamp, scopes } from "../server/scopes";
import { spawn } from "node:child_process";
import { AgentHooks } from "../server/agent-hooks";
import { CheckWatches } from "../server/check-watches";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import type { Obligation, Workspace } from "../shared/model";
import { clock, workspace } from "./fixtures";

/**
 * 876.2 (F8): the main agent's turn-end roll-up also counts the tasks its coordinators (any agent it handed a task to)
 * finished since it last heard, including the ones Follow-up closed because their PRs landed. A dry-run close changes
 * no task, so it never counts. Each finished task is counted once; off with One list of tasks nothing moves.
 * a-count-never-costs-a-turn: the count never makes a Stop-hook continuation by itself (it rides on one that continues
 * for something else, or on the next prompt's hook text), and nothing finished before its first run counts.
 */
const iso = (ms: number) => new Date(ms).toISOString();
const hour = 3_600_000;
const task = (id: string, patch: Partial<Obligation> = {}): Obligation => ({ id, title: `Task ${id}`, status: "done", afterPrs: [], evidence: "Shipped", enable_follow_up: false, revision: 1, workingAgentId: "area-agent", updatedAt: iso(clock - hour), finishedAt: iso(clock - hour), ...patch });
const lead = (obligations: Obligation[], patch: Partial<Workspace> = {}) => workspace({ id: "lead", mainAgentId: "lead-agent", obligations, prs: [], ...patch });
const base = { trigger: "hook" as const, role: "main" as const, root: true, nudgeOn: false, changed: false, synced: false, needsYouCalled: false, askedElsewhere: false, now: clock };

test("876.2: the tasks a coordinator finished count; the main agent's own, open, waived, old and dry-run ones don't", () => {
  const w = lead([
    task("a1b2c3d4-0001"),
    task("a1b2c3d4-0002", { closedBy: { at: iso(clock - 2 * hour), landedAt: iso(clock - 9 * hour), notice: "PRs landed" }, finishedAt: iso(clock - 2 * hour) }),
    task("a1b2c3d4-0003", { workingAgentId: "lead-agent" }),
    task("a1b2c3d4-0004", { workingAgentId: undefined }),
    task("a1b2c3d4-0005", { status: "working", finishedAt: undefined }),
    task("a1b2c3d4-0006", { status: "waived" }),
    task("a1b2c3d4-0007", { finishedAt: iso(clock - 100 * hour) }),
    task("a1b2c3d4-0008", { movedTo: { host: "other-box", at: iso(clock - hour) } }),
  ]);
  const done = coordinatorsDone(w, clock);
  assert.deepEqual(Object.keys(done).sort(), [`a1b2c3d4@${iso(clock - 2 * hour)}`, `a1b2c3d4@${iso(clock - hour)}`].sort(), "keys are id8@finishedAt");
  assert.equal(Object.keys(done).length, 2, "a coordinator's own done and Follow-up's landed-work close");
  // A dry-run close only logs: the task stays open, so nothing counts.
  assert.equal(Object.keys(coordinatorsDone(lead([task("a1b2c3d4-0009", { status: "waiting", finishedAt: undefined })]), clock)).length, 0);
  // No backlog: nothing finished before the count first ran.
  assert.deepEqual(Object.keys(coordinatorsDone(w, clock, iso(clock - 90 * 60_000))), [`a1b2c3d4@${iso(clock - hour)}`], "the close two hours ago predates the first run");
  // A task done again after a reopen counts again (a new finishedAt).
  assert.notDeepEqual(Object.keys(coordinatorsDone(lead([task("a1b2c3d4-0001", { finishedAt: iso(clock - 5 * hour) })]), clock)), Object.keys(coordinatorsDone(lead([task("a1b2c3d4-0001")]), clock)));
});

test("876.2: scopes.json gives the main agent the finished tasks with or without PR news, only while the switch is on", () => {
  const state = { version: 1 as const, workspaces: [lead([task("a1b2c3d4-0001"), task("e5f6a7b8-0002")])] };
  const on = scopes(state, undefined, clock, undefined, undefined, undefined, iso(clock - 10 * hour))["lead-agent"];
  assert.equal(on.rollup!.line, "", "no coordinator PRs: no PR part");
  assert.equal(Object.keys(on.rollup!.done!).length, 2);
  assert.equal(scopes(state, undefined, clock, undefined, undefined, undefined, null)["lead-agent"].rollup, undefined, "off: as before");
  assert.equal(scopes(state, undefined, clock, undefined, undefined, undefined, iso(clock - 30 * 60_000))["lead-agent"].rollup, undefined, "all finished before the first run: nothing");
  assert.equal(scopes(state, undefined, clock)["lead-agent"].rollup, undefined, "off by default for callers that don't write scopes.json");
});

test("876.2: the count rides only on a turn end that continues for something else, each task once", () => {
  const done = { "a1b2c3d4@2026-01-01T00:00:00.000Z": "2026-01-01T00:00:00.000Z", "e5f6a7b8@2026-01-01T01:00:00.000Z": "2026-01-01T01:00:00.000Z" };
  const rollup = { line: "", prs: {}, done };
  // a-count-never-costs-a-turn: alone, it never continues the turn.
  const alone = turnEndDecision({ ...base, rollup, rollupSaid: null, rollupDoneSaid: null });
  assert.equal(alone.any, false, "the count alone is no reason to continue");
  assert.equal(alone.rollup, null);
  // With something else to say (here a close notice), it rides along.
  const closed = [{ key: "c0ffee01@2026-01-01T02:00:00.000Z", line: "Closed: its PRs landed." }];
  const d = turnEndDecision({ ...base, rollup, rollupSaid: null, rollupDoneSaid: null, closed, closedSaid: null });
  assert.equal(d.any, true);
  assert.equal(d.rollup, "2 tasks done by coordinators since your last turn.");
  assert.doesNotMatch(d.rollup!, NOT_A_STOP, "a finished task is news, never a stop");
  assert.equal(turnEndDecision({ ...base, rollup, rollupDoneSaid: done, closed, closedSaid: null }).rollup, null, "heard already");
  assert.equal(turnEndDecision({ ...base, rollup, rollupDoneSaid: { "a1b2c3d4@2026-01-01T00:00:00.000Z": "x" }, closed, closedSaid: null }).rollup, "1 task done by coordinators since your last turn.", "only the new one counts");
  assert.equal(turnEndDecision({ ...base, role: "contributor", rollup, rollupDoneSaid: null, closed, closedSaid: null }).rollup, null, "the main agent's only");
  // PR news continues the turn anyway: one line, the PRs, then the count. PR news alone keeps the old line.
  const prs = { line: "Coordinators' PRs: 1 green (example/app#42). Merges are yours.", prs: { "example/app#42": "green" as const }, done };
  assert.equal(turnEndDecision({ ...base, rollup: prs, rollupSaid: null, rollupDoneSaid: null }).rollup, `${prs.line} 2 tasks done by coordinators since your last turn.`);
  assert.equal(turnEndDecision({ ...base, rollup: prs, rollupSaid: null, rollupDoneSaid: done }).rollup, prs.line);
  assert.equal(turnEndDecision({ ...base, rollup: prs, rollupSaid: prs.prs, rollupDoneSaid: null }).any, false, "PRs heard: the count alone waits");
});

test("a-count-never-costs-a-turn: a count no turn end carried goes in the next prompt's hook text", () => {
  const done = { "a1b2c3d4@2026-01-01T00:00:00.000Z": "2026-01-01T00:00:00.000Z" };
  const rollup = { line: "", prs: {}, done };
  const said = promptDone("main", rollup, { prs: { "example/app#42": "green" } });
  assert.equal(said.line, "1 task done by coordinators since your last turn.");
  assert.deepEqual(said.receipt && { prs: said.receipt.prs, done: said.receipt.done }, { prs: { "example/app#42": "green" }, done }, "the PRs it heard stay heard");
  assert.equal(promptDone("main", rollup, { done }).line, null, "heard already");
  assert.equal(promptDone("contributor", rollup, null).line, null);
});

test("876.2: no burst at install: the first-run stamp is written once and kept", async t => {
  const directory = await tempDir(t, "rollup-since-");
  const path = join(directory, "rollup-done-since.json");
  const first = await firstRunStamp(path, () => clock)();
  assert.equal(first, iso(clock));
  assert.equal(await firstRunStamp(path, () => clock + 5 * hour)(), first, "a restart keeps the first run");
  await writeFile(path, "{not json");
  assert.equal(await firstRunStamp(path, () => clock + 9 * hour)(), iso(clock + 9 * hour), "unreadable: from now, never the past");
});

test("a-count-never-costs-a-turn: through the real hook, Stop stays quiet and the next prompt says the count once", async t => {
  const directory = await tempDir(t, "rollup-hook-");
  const hooks = new AgentHooks(directory, "/fixture/client.js", [join(directory, "claude/settings.json"), join(directory, "codex/hooks.json")]);
  await mkdir(join(directory, "claude"));
  await hooks.start();
  t.after(() => hooks.stop());
  const finished = iso(Date.now() - hour);
  const w = lead([task("a1b2c3d4-0001", { finishedAt: finished })]);
  const agents = scopes({ version: 1, workspaces: [w] }, undefined, Date.now(), undefined, undefined, undefined, iso(Date.now() - 2 * hour));
  await writeFile(join(directory, "scopes.json"), JSON.stringify({ version: 1, agents }));
  const run = async (event: Record<string, unknown>) => {
    const child = spawn(process.execPath, [join(directory, "agent-hook.mjs")], { env: { ...process.env, PASEO_AGENT_ID: "lead-agent", FOLLOW_UP_RECOVERY: "", FOLLOW_UP_HOOK_IMPORT: "" }, stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", c => { output += c; });
    await new Promise<void>((resolve, reject) => { child.once("error", reject); child.once("exit", () => resolve()); child.stdin.end(JSON.stringify({ session_id: "s", ...event })); });
    return output ? JSON.parse(output) as { hookSpecificOutput?: { additionalContext?: string } } : null;
  };
  // A quiet turn (no tools, nothing else to say): the count alone makes no continuation.
  // Nothing heard yet: the first prompt says it, then a quiet turn's Stop makes no continuation.
  const synced = () => writeFile(join(directory, "hook-state", "sync-lead-agent.json"), JSON.stringify({ workspaceId: "lead", at: Date.now() + 60_000 }));
  const first = await run({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
  await synced();
  assert.match(first?.hookSpecificOutput?.additionalContext ?? "", /1 task done by coordinators since your last turn\./);
  const said = JSON.parse(await readFile(join(directory, "hook-state", "rollup-lead-agent.json"), "utf8"));
  assert.deepEqual(Object.keys(said.done), [`a1b2c3d4@${finished}`], "said at the prompt, receipted");
  assert.equal(await run({ hook_event_name: "Stop" }), null, "Stop: no continuation for the count");
  const next = await run({ hook_event_name: "UserPromptSubmit", prompt: "next" });
  await synced();
  assert.doesNotMatch(next?.hookSpecificOutput?.additionalContext ?? "", /tasks? done by coordinators/, "once");
  // A new finish arrives while the agent works: Stop still stays quiet, the next prompt says it.
  const later = iso(Date.now() - 60_000);
  const w2 = lead([task("a1b2c3d4-0001", { finishedAt: finished }), task("e5f6a7b8-0002", { finishedAt: later })]);
  await writeFile(join(directory, "scopes.json"), JSON.stringify({ version: 1, agents: scopes({ version: 1, workspaces: [w2] }, undefined, Date.now(), undefined, undefined, undefined, iso(Date.now() - 2 * hour)) }));
  assert.equal(await run({ hook_event_name: "Stop" }), null);
  const third = await run({ hook_event_name: "UserPromptSubmit", prompt: "more" });
  assert.match(third?.hookSpecificOutput?.additionalContext ?? "", /1 task done by coordinators since your last turn\./);
});

test("876.2: the Stop hook passes what the agent heard, and its own watch keeps the count's receipt", async t => {
  process.env.FOLLOW_UP_HOOK_IMPORT = "1";
  // @ts-expect-error plain JS hook, generated into hook-source.ts
  const hook = await import("../server/agent-hook.mjs") as { stopDecision: (f: Record<string, unknown>) => { rollup: string | null; any: boolean } };
  const done = { "a1b2c3d4@2026-01-01T00:00:00.000Z": "2026-01-01T00:00:00.000Z" };
  const facts = { workspace: { id: "lead" }, contributor: false, root: true, brief: null, agentId: "lead-agent", turn: { startedAt: clock - 1000 }, synced: null, called: null, due: [], receipt: {}, now: clock, rollup: { line: "", prs: {}, done } };
  assert.equal(hook.stopDecision({ ...facts, rollupSaid: null }).any, false, "the count alone continues nothing");
  const prs = { line: "Coordinators' PRs: 1 green (example/app#42). Merges are yours.", prs: { "example/app#42": "green" }, done };
  assert.equal(hook.stopDecision({ ...facts, rollup: prs, rollupSaid: null }).rollup, `${prs.line} 1 task done by coordinators since your last turn.`);
  assert.equal(hook.stopDecision({ ...facts, rollup: prs, rollupSaid: null, rollupDoneSaid: done }).rollup, prs.line);
  // The worker writing a watch's PR state into the same receipt keeps what the agent heard of finished tasks.
  const directory = await tempDir(t, "rollup-done-");
  await mkdir(join(directory, "hook-state"), { recursive: true });
  await writeFile(join(directory, "hook-state", "rollup-lead-agent.json"), JSON.stringify({ prs: {}, done, at: clock }));
  const store = trackPersistence(directory, new CheckWatches(directory, { snapshot: async () => ({ version: 1, workspaces: [] }) as never, agent: async () => ({ status: "idle", archived: false, workspaceId: "lead" }), quietSince: () => clock, now: () => clock }));
  await (store as unknown as { told(a: string, p: string, k: string): Promise<void> }).told("lead-agent", "example/app#42", "passed");
  const said = JSON.parse(await readFile(join(directory, "hook-state", "rollup-lead-agent.json"), "utf8"));
  assert.deepEqual(said.done, done);
  assert.deepEqual(said.prs, { "example/app#42": "green" });
});
