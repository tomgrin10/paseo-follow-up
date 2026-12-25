import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { testQueue } from "./support/queue";
import { hookEnv } from "./support/hook-env";
import { clock, workspace } from "./fixtures";
import { CheckWatches } from "../server/check-watches";
import { waitForChecksAnswer } from "../server/wait-for-checks";
import { AgentHooks } from "../server/agent-hooks";
import { scopes } from "../server/scopes";
import { mergesOf } from "../shared/coordination";
import { promptDone, turnEndDecision } from "../shared/turn-checks.mjs";
import type { WatchedPr } from "../shared/check-watch";
import type { Workspace } from "../shared/model";

/**
 * a-result-is-told-once-and-a-merge-always (invariant 876.4). A green head an agent already heard of isn't sent again
 * when it calls wait_for_checks again: the reply says so at once and the wait goes on for what comes next. And every
 * merge of a workspace's PR reaches its main agent, in the text of its next turn, without starting one.
 */
const iso = (ms: number) => new Date(ms).toISOString();
const hour = 3_600_000, minute = 60_000;
const KEY = "example/app#12";
type Snap = NonNullable<WatchedPr["snapshot"]>;
const pr = (s: Partial<Snap> = {}): WatchedPr => ({ key: KEY, repo: "example/app", number: 12, error: null,
  snapshot: { url: "https://github.com/example/app/pull/12", state: "OPEN", head: "abcdef1234", conflict: false, complete: true, observedAt: iso(clock), failedChecks: [], otherFailedChecks: [], checksPending: false, checksRunning: false, checksSeen: 4, ...s } });

async function bench(t: { after: (f: () => Promise<void>) => void }) {
  const directory = await tempDir(t, "told-once-");
  const w = { id: "ws1", mainAgentId: "a1", contributorAgentIds: ["c1"], enable_tracking: true, archived: false, enable_auto_sends: false, batches: [] as unknown[], prs: [pr()] };
  const state = { workspaces: [w] };
  const at = { now: clock, status: "idle" };
  const open = () => trackPersistence(directory, new CheckWatches(directory, { snapshot: async () => state as never, agent: async () => ({ status: at.status, archived: false, workspaceId: "ws1" }), quietSince: () => clock - hour, now: () => at.now }));
  const store = open();
  const q = await testQueue(directory); store.attachQueue(q.queue); q.queue.start();
  t.after(async () => { q.queue.stop(); });
  /** Time passes and the engine reads the PR: `s` is what GitHub says now. */
  const pass = async (s: Partial<Snap> = {}, ms = minute) => { at.now += ms; w.prs = [pr({ ...s, observedAt: iso(at.now) })]; await store.evaluate(); await q.queue.idle(); };
  const call = async (agentId = "a1", s: Partial<Snap> | null = {}, minutes?: number) => {
    at.now += minute;
    return waitForChecksAnswer({ agentId, prs: ["#12"], ...(minutes ? { minutes } : {}) }, { state: async () => state as never, watches: store, nudge: async () => { if (s) w.prs = [pr({ ...s, observedAt: iso(at.now) })]; }, hostVersion: async () => "0.17.1" });
  };
  const texts = () => q.delivered.map(d => d.text);
  return { directory, store, open, q, w, at, pass, call, texts };
}

test("a green head already sent isn't sent again: the reply says so and the wait goes on to the merge", async t => {
  const b = await bench(t);
  await b.call("a1", { checksRunning: true, checksPending: true });
  await b.pass();
  assert.equal(b.texts().length, 1); assert.match(b.texts()[0]!, /all checks passed on abcdef1/);
  const again = await b.call();
  assert.match(again.text, /all checks passed on abcdef1\. You already had this result/);
  assert.match(again.text, /one message in the next 3 h if it merges, closes or conflicts/);
  assert.doesNotMatch(again.text, /when the checks on the current head finish/, "nothing on this head is awaited");
  assert.deepEqual(again.done.map(d => d.result), ["passed"]); assert.deepEqual(again.waiting, [KEY]);
  await b.pass(); await b.pass();
  assert.equal(b.texts().length, 1, "the same result for the same head");
  await b.pass({ state: "MERGED" });
  assert.equal(b.texts().length, 2); assert.match(b.texts()[1]!, /example\/app#12: merged\.$/);
  assert.deepEqual(await b.store.list(), []);
});

test("a green the reply itself said counts as heard, also after a restart", async t => {
  const b = await bench(t);
  const first = await b.call();
  assert.match(first.text, /all checks passed on abcdef1\.$/); assert.deepEqual(first.waiting, []);
  await b.store.flush();
  const reopened = b.open();
  const w = await reopened.add({ agentId: "a1", workspaceId: "ws1", prKey: KEY, url: "", ms: hour });
  assert.equal(w.heard?.head, "abcdef1234");
  const other = await reopened.add({ agentId: "c1", workspaceId: "ws1", prKey: KEY, url: "", ms: hour });
  assert.equal(other.heard, undefined, "another agent hasn't heard it");
});

test("a green waiting for a running turn is dropped once that turn's own call said it", async t => {
  const b = await bench(t);
  await b.call("a1", { checksRunning: true, checksPending: true });
  b.at.status = "running";
  await b.pass();
  assert.equal(b.texts().length, 0, "held for the turn's end");
  assert.match((await b.call()).text, /all checks passed on abcdef1/);
  b.at.status = "idle";
  for (const i of b.q.queue.list().items) await b.q.queue.retry(i.id);
  await b.q.queue.idle();
  assert.equal(b.texts().length, 0, "said once, in the reply");
});

test("a new head, a new run on the same head and a failure are new results", async t => {
  const b = await bench(t);
  await b.call(); await b.call();
  await b.pass({ checksRunning: true, checksPending: true });
  await b.pass();
  assert.equal(b.texts().length, 1, "its checks ran again on that head"); assert.match(b.texts()[0]!, /all checks passed on abcdef1/);
  await b.call();
  await b.pass({ head: "9876543fed", checksRunning: true, checksPending: true });
  await b.pass({ head: "9876543fed" });
  assert.equal(b.texts().length, 2); assert.match(b.texts()[1]!, /all checks passed on 9876543/);
  await b.call("a1", { head: "9876543fed" });
  await b.pass({ head: "9876543fed", failedChecks: ["lint"] });
  assert.match(b.texts()[2]!, /1 check failed on 9876543/);
  const fixed = await b.call("a1", { head: "9876543fed" });
  assert.match(fixed.text, /all checks passed on 9876543\.$/, "green after a failure is news again");
});

test("a heard wait's time limit ends it silently, and a read that didn't come never promises a green message", async t => {
  const b = await bench(t);
  await b.call();
  const unread = await b.call("a1", null, 30);
  assert.match(unread.text, /You already had this result/, "answered from what is stored, though the read didn't come");
  assert.match(unread.text, /in the next 30 min/);
  await b.pass({}, hour);
  assert.equal(b.texts().length, 0, "the reply named the limit"); assert.deepEqual(await b.store.list(), []);
  await b.call("a1", { head: "9876543fed", checksRunning: true, checksPending: true }, 30);
  await b.pass({ head: "9876543fed", checksRunning: true, checksPending: true }, hour);
  assert.match(b.texts()[0]!, /stopped waiting after the time limit/, "a wait for an open result still says it ran out");
});

test("a wait that begins while a pass queues another message isn't lost", async t => {
  const b = await bench(t);
  await b.call("c1", { checksRunning: true, checksPending: true });
  let begun: Promise<unknown> | null = null;
  const agent = (b.store as unknown as { deps: { agent: (id: string) => Promise<unknown> } }).deps;
  const real = agent.agent;
  agent.agent = async id => { if (!begun) { begun = b.store.add({ agentId: "a1", workspaceId: "ws1", prKey: KEY, url: "", ms: hour }); await begun; } return real(id); };
  await b.pass();
  assert.deepEqual((await b.store.list()).map(w => w.agentId), ["a1"]);
});

const merged = (n: number, at: number): Workspace["prs"][number] => ({ key: `example/app#${n}`, repo: "example/app", number: n, stack: "", parent: null, disposition: null, error: null,
  snapshot: { ...workspace({}).prs[0]?.snapshot, title: "A change", url: `https://github.com/example/app/pull/${n}`, state: "MERGED", head: "abcdef1234", complete: true, observedAt: iso(at), mergedAt: iso(at) } }) as never;
const lead = (prs: Workspace["prs"]) => workspace({ id: "lead", mainAgentId: "lead-agent", obligations: [], prs });
const turn = { trigger: "hook" as const, role: "main" as const, root: true, nudgeOn: false, changed: false, synced: false, needsYouCalled: false, askedElsewhere: false, now: clock };

test("the main agent's scope lists its workspace's fresh merges, none from before the first run", () => {
  const w = lead([merged(41, clock - hour), merged(42, clock - 5 * hour), merged(43, clock - 100 * hour), { ...merged(44, clock), snapshot: { ...merged(44, clock).snapshot!, state: "OPEN", mergedAt: null } }]);
  assert.deepEqual(mergesOf(w, clock), { "example/app#41": iso(clock - hour), "example/app#42": iso(clock - 5 * hour) });
  assert.deepEqual(Object.keys(mergesOf(w, clock, iso(clock - 2 * hour))), ["example/app#41"]);
  const state = { version: 1 as const, workspaces: [w] };
  const e = scopes(state, undefined, clock, undefined, undefined, undefined, null, false, iso(clock - 9 * hour))["lead-agent"];
  assert.deepEqual(Object.keys(e.rollup!.merged!), ["example/app#41", "example/app#42"], "also with the finished-task count off");
  assert.equal(scopes(state, undefined, clock)["lead-agent"].rollup, undefined);
});

test("a merge rides along and never continues a turn", () => {
  const rollup = { line: "", prs: {}, merged: { "example/app#41": iso(Date.now() - hour) } };
  assert.equal(turnEndDecision({ ...turn, rollup }).any, false);
  const closed = [{ key: "c0ffee01@2026-01-01T02:00:00.000Z", line: "Closed: its PRs landed." }];
  assert.equal(turnEndDecision({ ...turn, rollup, closed, closedSaid: null }).rollup, "Merged since you last heard: example/app#41.");
  assert.equal(turnEndDecision({ ...turn, rollup, rollupMergedSaid: rollup.merged, closed, closedSaid: null }).rollup, null);
  const said = promptDone("main", rollup, { prs: { "example/app#50": "green" }, done: { x: "y" } });
  assert.equal(said.line, "Merged since you last heard: example/app#41.");
  assert.deepEqual(said.receipt && { prs: said.receipt.prs, done: said.receipt.done, merged: said.receipt.merged }, { prs: { "example/app#50": "green" }, done: { x: "y" }, merged: rollup.merged }, "what it heard stays heard");
  assert.equal(promptDone("contributor", rollup, null).line, null);
  const many = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`example/app#${60 + i}`, iso(clock)]));
  assert.match(promptDone("main", { merged: many }, null).line!, /example\/app#64 and 2 more\.$/);
});

test("a merge its own wait told isn't repeated, whether by message or in the reply", async t => {
  const b = await bench(t);
  await mkdir(join(b.directory, "hook-state"), { recursive: true });
  await writeFile(join(b.directory, "hook-state", "rollup-a1.json"), JSON.stringify({ prs: {}, done: { x: "y" }, merged: { "example/app#5": iso(clock) }, at: clock }));
  await b.call("a1", { checksRunning: true, checksPending: true });
  await b.pass({ state: "MERGED" });
  const receipt = async () => JSON.parse(await readFile(join(b.directory, "hook-state", "rollup-a1.json"), "utf8"));
  const said = await receipt();
  assert.deepEqual(Object.keys(said.merged).sort(), [KEY, "example/app#5"].sort()); assert.deepEqual(said.done, { x: "y" });
  await writeFile(join(b.directory, "hook-state", "rollup-a1.json"), JSON.stringify({ prs: {} }));
  await b.call("a1", { state: "MERGED" });
  assert.deepEqual(Object.keys((await receipt()).merged), [KEY], "the reply said it");
});

test("through the real hook: Stop stays quiet, the next prompt names the merge once", async t => {
  const directory = await tempDir(t, "merge-hook-");
  const hooks = new AgentHooks(directory, "/fixture/client.js", [join(directory, "claude/settings.json"), join(directory, "codex/hooks.json")]);
  await mkdir(join(directory, "claude")); await hooks.start(); t.after(() => hooks.stop());
  const put = async (prs: Workspace["prs"]) => writeFile(join(directory, "scopes.json"), JSON.stringify({ version: 1, agents: scopes({ version: 1, workspaces: [lead(prs)] }, undefined, Date.now(), undefined, undefined, undefined, null, false, iso(Date.now() - 9 * hour)) }));
  const run = async (event: Record<string, unknown>) => {
    const child = spawn(process.execPath, [join(directory, "agent-hook.mjs")], { env: hookEnv({ PASEO_AGENT_ID: "lead-agent", FOLLOW_UP_RECOVERY: "", FOLLOW_UP_HOOK_IMPORT: "" }), stdio: ["pipe", "pipe", "pipe"] });
    let output = ""; child.stdout.on("data", c => { output += c; });
    await new Promise<void>((ok, bad) => { child.once("error", bad); child.once("exit", () => ok()); child.stdin.end(JSON.stringify({ session_id: "s", ...event })); });
    return output;
  };
  const synced = () => writeFile(join(directory, "hook-state", "sync-lead-agent.json"), JSON.stringify({ workspaceId: "lead", at: Date.now() + minute }));
  await put([]);
  await run({ hook_event_name: "UserPromptSubmit", prompt: "hi" }); await synced();
  await put([merged(41, Date.now() - minute)]);
  assert.equal(await run({ hook_event_name: "Stop" }), "", "a merge alone never continues the turn");
  assert.match(await run({ hook_event_name: "UserPromptSubmit", prompt: "next" }), /Merged since you last heard: example\/app#41\./);
  await synced();
  assert.equal(await run({ hook_event_name: "Stop" }), "");
  assert.doesNotMatch(await run({ hook_event_name: "UserPromptSubmit", prompt: "more" }), /Merged since/);
});
