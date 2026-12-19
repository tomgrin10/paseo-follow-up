import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { agentOpenWork, agentOpenWorkRpc, OPEN_WORK, turnsGoOut } from "../shared/agent-open-work";
import type { Obligation } from "../shared/model";
import { clock, workspace } from "./fixtures";

/**
 * open-tasks-survive-compaction (S3): one small read for Smart Session around an agent's compaction: the open tasks the
 * agent owns, is linked to, or holds as its workspace's main agent, and the developer turns still without a task.
 */
const iso = (ms: number) => new Date(ms).toISOString();
const task = (id: string, patch: Partial<Obligation> = {}): Obligation => ({ id, title: `Fix the widget cache ${id}`, status: "working", afterPrs: [], evidence: "", enable_follow_up: false, revision: 1, updatedAt: iso(clock - 60_000), ...patch });

test("open-tasks-survive-compaction: an agent's owned, linked and main-held open tasks, live work first", () => {
  const ws = [
    workspace({ id: "w1", mainAgentId: "lead-1", obligations: [
      task("c0ffee01-a", { workingAgentId: "area-7", status: "waiting" }),
      task("c0ffee02-b", { workingAgentId: "area-7", status: "done" }),
      task("c0ffee03-c", { workingAgentId: "other-2", linked: [{ agentId: "area-7", title: null, at: iso(clock) }] }),
      task("c0ffee04-d", { workingAgentId: "other-2" }),
      task("c0ffee05-e", { status: "pending" }),
    ] }),
    workspace({ id: "w2", mainAgentId: "area-7", obligations: [task("c0ffee06-f", { status: "blocked" }), task("c0ffee07-g", { workingAgentId: "other-2" })] }),
    workspace({ id: "w3", archived: true, obligations: [task("c0ffee08-h", { workingAgentId: "area-7" })] }),
  ];
  const out = agentOpenWork(ws, "area-7", null, clock);
  assert.deepEqual(out.tasks.map(t => [t.id, t.status, t.why]), [["c0ffee03", "working", "linked"], ["c0ffee01", "waiting", "owner"], ["c0ffee06", "blocked", "main"]]);
  assert.equal(out.more, 0);
  assert.deepEqual(out.undisposed, []);
  assert.deepEqual(agentOpenWork(ws, "lead-1", null, clock).tasks.map(t => t.id), ["c0ffee05"], "the main agent holds only the tasks nobody else owns");
  assert.deepEqual(agentOpenWork(ws, "nobody-9", null, clock), { tasks: [], more: 0, undisposed: [] });
});

test("open-tasks-survive-compaction: the read stays small; extra tasks are a count", () => {
  const many = Array.from({ length: 30 }, (_, i) => task(`d00d${String(i).padStart(4, "0")}-x`, { workingAgentId: "area-7", title: "A long title that keeps going well past what any row needs to say about the work ".repeat(3) }));
  const out = agentOpenWork([workspace({ obligations: many })], "area-7", null, clock);
  assert.equal(out.tasks.length, OPEN_WORK.maxTasks);
  assert.equal(out.more, 30 - OPEN_WORK.maxTasks);
  assert.ok(out.tasks.every(t => t.title.length <= OPEN_WORK.titleChars));
  agentOpenWorkRpc.output.parse(out);
});

test("open-tasks-survive-compaction: pending developer turns come from the hook's list, old ones dropped", () => {
  const file = { pending: [
    { turn: "a1b2", at: iso(clock - 9 * 86_400_000), words: "an old ask" },
    { turn: "c3d4", at: iso(clock - 3_600_000), words: "please also add a retry to the uploader" },
    { turn: "e5f6", at: iso(clock - 60_000), words: "x".repeat(400) },
  ] };
  const out = agentOpenWork([], "area-7", file, clock);
  assert.deepEqual(out.undisposed.map(u => u.turn), ["c3d4", "e5f6"]);
  assert.ok(out.undisposed[1].words.length <= OPEN_WORK.wordsChars);
  assert.deepEqual(agentOpenWork([], "area-7", { pending: "broken" }, clock).undisposed, [], "an unreadable list is none");
  agentOpenWorkRpc.output.parse(out);
});

test("open-tasks-survive-compaction: the worker serves it read-only and reads pending turns only while the switch is on", async () => {
  const src = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  const at = src.indexOf("handle(agentOpenWorkRpc");
  assert.ok(at > 0, "the RPC is registered");
  const body = src.slice(at, src.indexOf("});", at));
  assert.match(body, /turnsGoOut\(dispositionsOn, await agentSettings\.turnDispositionSettings\(\)\.then\(s => s\.dryRun, \(\) => true\)\)/);
  assert.match(body, /live && /, "the pending file is read only when the turns go out");
  assert.doesNotMatch(body, /store\.(update|write|mutate)|send|wake/i, "never writes or sends");
});

test("open-tasks-survive-compaction: no pending turn reaches another plugin while the line is off or in its dry run", () => {
  assert.equal(turnsGoOut(true, true), false, "dry run on (the default): nothing");
  assert.equal(turnsGoOut(true, undefined), false, "unknown dry run counts as dry");
  assert.equal(turnsGoOut(false, false), false, "switch off: nothing");
  assert.equal(turnsGoOut(true, false), true, "live: the turns go out");
  // Dry run on: the worker passes no pending file, so the reply carries an empty list and Smart Session's
  // request_compaction reply adds nothing (its undisposedLines([]) is []).
  const file = { pending: [{ turn: "c3d4", at: iso(clock - 60_000), words: "please also add a retry" }] };
  const gated = agentOpenWork([], "area-7", turnsGoOut(true, true) ? file : null, clock);
  assert.deepEqual(gated.undisposed, []);
  assert.deepEqual(agentOpenWork([], "area-7", turnsGoOut(true, false) ? file : null, clock).undisposed.map(u => u.turn), ["c3d4"]);
});
