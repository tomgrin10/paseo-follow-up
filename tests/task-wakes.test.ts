import test from "node:test";
import assert from "node:assert/strict";
import { emptyWakeBook, mergeWakeSettings, planWakes, wakeLadder, wakeSettings, wakesView, WAKE_DEFAULTS, type WakeBook, type WakeSettings } from "../shared/task-wakes";
import type { Obligation, Workspace } from "../shared/model";
import { updateObligation } from "../server/obligations";
import { pr, workspace } from "./fixtures";

/**
 * a-stopped-task-wakes-its-owner, a-wake-never-reaches-an-archived-or-held-agent, wakes-are-capped-per-agent
 * (2026-12-16). Every string and number is invented; the shape is the day's: a coordinator owns a task, a builder it
 * started is linked to it, the builder went idle and nothing ran for a long time, and nobody heard.
 */
const t0 = Date.parse("2026-12-16T09:00:00Z");
const MIN = 60_000;
const live: WakeSettings = { ...WAKE_DEFAULTS, dryRun: false };
type Agents = NonNullable<Workspace["taskAgents"]>;
const task = (id: string, patch: Partial<Obligation> = {}): Obligation => ({ id, title: `Tidy the ${id} pages`, status: "working", afterPrs: [], evidence: "", enable_follow_up: false, revision: 1, ...patch });

function shape(agents: Agents = {}, obligations?: Obligation[], id = "ws-lark"): Workspace {
  const w = workspace({ id, mainAgentId: "main-1", prs: [], obligations: obligations ?? [task("task-aa11bb22", { workingAgentId: "coord-1", linked: [{ agentId: "build-1", title: "Builder Fen", at: new Date(t0 - 90 * MIN).toISOString() }], updatedAt: new Date(t0 - 60 * MIN).toISOString() })] });
  w.taskAgents = {
    "main-1": { title: "Main", state: "idle" },
    "coord-1": { title: "Coordinator Reed", state: "idle", parentAgentId: "main-1" },
    "build-1": { title: "Builder Fen", state: "idle", parentAgentId: "coord-1" },
    ...agents,
  };
  return w;
}
/** Runs the planner every minute from t0 for `minutes`, returning every wake and the final book. */
function run(ws: Workspace[] | ((at: number) => Workspace[]), minutes: number, settings = live, start = emptyWakeBook(settings.dryRun), from = t0) {
  let book: WakeBook = start;
  const wakes: ReturnType<typeof planWakes>["wakes"] = []; const holds: ReturnType<typeof planWakes>["holds"] = [];
  for (let m = 0; m <= minutes; m++) {
    const at = from + m * MIN;
    const p = planWakes(typeof ws === "function" ? ws(at) : ws, book, settings, at);
    book = p.book; wakes.push(...p.wakes); holds.push(...p.holds);
  }
  return { book, wakes, holds };
}

const owner = (wakes: ReturnType<typeof planWakes>["wakes"]) => wakes.filter(w => w.kind === "owner");

test("a-stopped-task-wakes-its-owner: dead backing for 15 min wakes the coordinator once, with the task", () => {
  const { wakes } = run([shape()], 25);
  // Before F3 nothing was sent at all; now exactly one wake, to the agent that started the idle builder.
  const sent = owner(wakes);
  assert.equal(sent.length, 1, JSON.stringify(wakes.map(w => [w.kind, w.to])));
  assert.equal(sent[0]!.to, "coord-1");
  assert.equal(sent[0]!.at, new Date(t0 + 15 * MIN).toISOString(), "at the 15-minute mark, not before");
  assert.match(sent[0]!.text, /task-aa1 "Tidy the task-aa11bb22 pages": nothing has moved it for 15 min; Builder Fen is idle\./);
});

test("a-stopped-task-wakes-its-owner: no answer in 30 min goes one level up, then no more", () => {
  const { wakes, holds } = run([shape()], 180);
  const owner = wakes.filter(w => w.kind === "owner").map(w => [w.to, (Date.parse(w.at) - t0) / MIN]);
  assert.deepEqual(owner, [["coord-1", 15]], "the main agent's step folds into its nothing-moves list");
  const main = wakes.filter(w => w.kind === "nothing-moves").map(w => [w.to, (Date.parse(w.at) - t0) / MIN]);
  assert.deepEqual(main, [["main-1", 15]], "nothing-moves: each task once per stop, never the same list again");
  assert.ok(holds.some(h => h.why === "top"), "the ladder ends at the main agent");
});

test("a-stopped-task-wakes-its-owner: with another task moving, the main agent hears it only as the last step", () => {
  const busy = task("task-cc33dd44", { workingAgentId: "coord-2" });
  const ws = shape({ "coord-2": { title: "Coordinator Sol", state: "working", parentAgentId: "main-1" } }, [...shape().obligations, busy]);
  const { wakes } = run([ws], 60);
  assert.deepEqual(wakes.map(w => [w.kind, w.to, (Date.parse(w.at) - t0) / MIN]), [["owner", "coord-1", 15], ["owner", "main-1", 45]]);
  assert.match(wakes[1]!.text, /Coordinator Reed had it first and nothing moved since/);
});

test("a-stopped-task-wakes-its-owner: the woken agent's turn leaves nothing behind: the ladder goes on, not over", () => {
  const other = task("task-cc33dd44", { workingAgentId: "coord-2" });
  // coord-1 runs for 3 minutes after its wake (16-18), then goes idle with nothing set.
  const ws = (at: number) => [shape({ "coord-1": { title: "Coordinator Reed", state: at >= t0 + 16 * MIN && at < t0 + 19 * MIN ? "working" : "idle", parentAgentId: "main-1" }, "coord-2": { title: "Coordinator Sol", state: "working", parentAgentId: "main-1" } }, [...shape().obligations, other])];
  const { wakes } = run(ws, 90);
  assert.deepEqual(wakes.map(w => [w.to, (Date.parse(w.at) - t0) / MIN]), [["coord-1", 15], ["main-1", 45]]);
});

test("a-stopped-task-wakes-its-owner: a task that moves again for 30 min starts over; a task that moves sends nothing", () => {
  const ws = (at: number) => [shape({ "build-1": { title: "Builder Fen", state: at >= t0 + 20 * MIN && at < t0 + 60 * MIN ? "working" : "idle", parentAgentId: "coord-1" } })];
  const { wakes } = run(ws, 80);
  assert.deepEqual(wakes.filter(w => w.kind === "owner").map(w => [w.to, (Date.parse(w.at) - t0) / MIN]), [["coord-1", 15], ["coord-1", 75]]);
  const moving = run([shape({ "build-1": { title: "Builder Fen", state: "working", parentAgentId: "coord-1" } })], 120);
  assert.deepEqual(moving.wakes, []);
  // A waitsFor, a check-back (one that can fire: Follow-up for the task on, #978) or an open question each move it: nothing is sent.
  for (const patch of [{ waitsFor: { url: "https://github.com/acme/kiln/pull/31", at: new Date(t0).toISOString() } }, { enable_follow_up: true, trigger: { event: "at" as const, at: new Date(t0 + 300 * MIN).toISOString() } }]) {
    const w = shape(); Object.assign(w.obligations[0]!, patch);
    assert.deepEqual(run([w], 60).wakes, [], JSON.stringify(patch));
  }
});

test("a-stopped-task-wakes-its-owner: the leaf owns the task: it hears it itself", () => {
  const w = shape({}, [task("task-ee55ff66", { workingAgentId: "coord-1" })]);
  delete w.taskAgents!["build-1"];
  const other = task("task-cc33dd44", { workingAgentId: "coord-2" });
  w.obligations.push(other); w.taskAgents!["coord-2"] = { title: "Coordinator Sol", state: "working" };
  assert.equal(run([w], 20).wakes[0]?.to, "coord-1");
  assert.deepEqual(wakeLadder({ workingAgentId: "coord-1" }, "build-1", shape().taskAgents as never, "main-1"), ["coord-1", "main-1"]);
  assert.deepEqual(wakeLadder({ workingAgentId: "coord-1" }, "coord-1", shape().taskAgents as never, "main-1"), ["coord-1", "main-1"]);
  assert.deepEqual(wakeLadder({ workingAgentId: undefined }, null, {}, "main-1"), ["main-1"]);
});

test("a-wake-never-reaches-an-archived-or-held-agent: archived moves up, held waits for the hold to end", () => {
  const other = () => task("task-cc33dd44", { workingAgentId: "coord-2" });
  const extra = { "coord-2": { title: "Coordinator Sol", state: "working" as const, parentAgentId: "main-1" } };
  const archived = shape({ ...extra, "coord-1": { title: "Coordinator Reed", state: "archived", parentAgentId: "main-1" } }, [...shape().obligations, other()]);
  const a = run([archived], 20);
  assert.deepEqual(a.wakes.map(w => w.to), ["main-1"], "never the archived coordinator");
  assert.ok(a.holds.some(h => h.why === "archived" && h.to === "coord-1"));
  // A hold on the owner itself counts as moving (taskBacking's pause). A hold on the next step up, the main agent here,
  // from 10 to 60: its step (due at 45) waits and goes on the first pass after the hold.
  const held = (at: number) => [shape({ ...extra, "main-1": { title: "Main", state: "idle", ...(at >= t0 + 10 * MIN && at < t0 + 60 * MIN ? { paused: true as const } : {}) } }, [...shape().obligations, other()])];
  const h = run(held, 65);
  assert.deepEqual(h.wakes.map(w => [w.to, (Date.parse(w.at) - t0) / MIN]), [["coord-1", 15], ["main-1", 60]]);
  assert.equal(h.holds.filter(x => x.why === "held").length, 1, "the hold is logged once, not every pass");
  // A held main agent gets no nothing-moves list either.
  const mainHeld = shape({ "main-1": { title: "Main", state: "idle", paused: true } });
  assert.ok(run([mainHeld], 120).wakes.every(w => w.to !== "main-1"));
  // An agent the directory hasn't answered for yet: wait, never skip past it.
  const unknown = shape({ ...extra }, [...shape().obligations, other()]); delete unknown.taskAgents!["coord-1"];
  unknown.taskAgents!["build-1"] = { title: "Builder Fen", state: "idle", parentAgentId: "coord-1" };
  const u = run([unknown], 30);
  assert.deepEqual(u.wakes, []); assert.ok(u.holds.some(x => x.why === "unknown"));
});

test("wakes-are-capped-per-agent: 3 an hour; the rest fold into the next wake's list, never dropped", () => {
  // Five tasks stopping 10 min apart, all owned by one coordinator; another task keeps the workspace moving.
  const tasks = Array.from({ length: 5 }, (_, i) => `task-${i}0${i}0abcd`);
  const ws = (at: number) => {
    const obligations = [task("task-cc33dd44", { workingAgentId: "coord-2" }), ...tasks.filter((_, i) => at >= t0 + i * 10 * MIN).map(id => task(id, { workingAgentId: "coord-1" }))];
    const w = shape({ "coord-2": { title: "Coordinator Sol", state: "working", parentAgentId: "main-1" } }, obligations);
    delete w.taskAgents!["build-1"];
    return [w];
  };
  const { wakes, holds } = run(ws, 130);
  const toCoord = wakes.filter(w => w.to === "coord-1");
  const at = toCoord.map(w => (Date.parse(w.at) - t0) / MIN);
  for (let i = 0; i < at.length; i++) assert.ok(at.filter(x => x > at[i]! - 60 && x <= at[i]!).length <= 3, `more than 3 wakes within an hour at ${at[i]}`);
  assert.ok(holds.some(h => h.why === "capped"));
  const named = new Set(toCoord.flatMap(w => w.tasks.map(t => t.taskId)));
  for (const id of tasks) assert.ok(named.has(id), `${id} was dropped`);
  assert.ok(toCoord.some(w => w.tasks.length > 1 && /tasks you're the nearest owner of/.test(w.text)), "folded into one list");
});

test("a-waiting-task-is-not-stopped: an open PR that needs nothing from its author holds the wake; one that does doesn't", () => {
  const at = new Date(t0 - 60 * MIN).toISOString();
  const thread = { id: "t1", path: "a.ts", line: 1, url: "https://github.com/example/app/pull/1#r1", body: "Rename it", at, by: "dana", own: false, answered: false };
  const seen = (snapshot: object, patch: Partial<Obligation> = {}, recorded = {}) => {
    const p = pr(); Object.assign(p.snapshot!, { state: "OPEN", complete: true, draft: false, failedChecks: [], checksPending: false, conflict: false, threads: [], reviewDecision: "REVIEW_REQUIRED" }, snapshot); Object.assign(p, recorded);
    const w = shape({}, [{ ...shape().obligations[0]!, afterPrs: [p.key], ...patch }]); w.prs = [p];
    return run([w], 60);
  };
  const quiet = seen({});
  assert.deepEqual(quiet.wakes, [], "open and green: somebody else merges it");
  assert.deepEqual(quiet.holds.map(h => h.why), ["pr"], "logged once, so the next reading can judge it");
  assert.deepEqual(seen({ complete: false }).wakes, [], "not read yet: still the wait");
  assert.deepEqual(seen({ draft: true }, { status: "waiting" }).wakes, []);
  for (const [name, s, patch] of [["failing checks", { failedChecks: ["test"] }, {}], ["a conflict", { conflict: true }, {}], ["an open review thread", { threads: [thread] }, {}], ["a draft it says it is working on", { draft: true }, {}], ["closed unmerged", { state: "CLOSED" }, {}], ["merged", { state: "MERGED" }, {}]] as [string, object, Partial<Obligation>][]) {
    const { wakes } = seen(s, patch);
    assert.equal(owner(wakes)[0]?.to, "coord-1", name);
  }
  const failing = owner(seen({ failedChecks: ["test"] }).wakes)[0]!.tasks[0]!;
  assert.deepEqual([failing.status, failing.prs.map(p => [p.checks, p.draft, p.conflict, p.asks])], ["working", [["failed", false, false, false]]], "the log keeps what the PR looked like");
});

test("a-waiting-task-is-not-stopped: a PR its agent merges itself needs that agent once it can merge", () => {
  const seen = (snapshot: object, record: object = { agentMerges: true }, parent?: object) => {
    const p = pr(record); Object.assign(p.snapshot!, { state: "OPEN", complete: true, reviewDecision: "APPROVED" }, snapshot);
    const under = parent ? pr({ key: "example/app#2", number: 2, agentMerges: true }) : null;
    if (under) { p.parent = under.key; Object.assign(under.snapshot!, { state: "OPEN", complete: true, reviewDecision: "APPROVED" }, parent); }
    const w = shape({}, [{ ...shape().obligations[0]!, afterPrs: [p.key] }]); w.prs = under ? [p, under] : [p];
    return owner(run([w], 20).wakes)[0]?.to ?? null;
  };
  assert.equal(seen({}), "coord-1", "nobody else will merge it");
  assert.equal(seen({ reviewDecision: "" }), "coord-1", "a repository that asks for no review");
  assert.equal(seen({}, {}, { }), null, "the developer merges");
  assert.equal(seen({ maintainersMerge: true }), null, "the repository's maintainers merge");
  assert.equal(seen({ checksPending: true }), null, "its checks still run");
  assert.equal(seen({ reviewDecision: "REVIEW_REQUIRED" }), null, "a reviewer first");
  assert.equal(seen({ mergeWhenReady: "on" }), null, "it merges by itself");
  assert.equal(seen({}, undefined, { checksPending: true }), null, "the PR under it can't merge yet");
  assert.equal(seen({}, undefined, {}), "coord-1", "the whole stack can");
});

test("a-stopped-task-wakes-its-owner: one agent woken for two workspaces in one pass gets two messages", () => {
  const { wakes } = run([shape(), shape({}, undefined, "ws-moss")], 20);
  const same = owner(wakes);
  assert.deepEqual(same.map(x => x.to), ["coord-1", "coord-1"]);
  assert.equal(new Set(same.map(x => x.messageId)).size, 2);
});

test("a-waiting-task-is-not-stopped: a date its agent chose holds the wake; the one every task gets doesn't", () => {
  const w = shape({}, []); w.taskAgents = shape().taskAgents;
  const write = (input: object) => { w.obligations = []; const o = updateObligation(w, { title: "Read the kiln log", status: "waiting", workingAgentId: "coord-1", caller: "coord-1", now: t0, ...input } as never); return o; };
  write({}); assert.equal(owner(run([w], 20).wakes)[0]?.to, "coord-1", "three days out by default says nothing");
  const o = write({ recheck: new Date(t0 + 120 * MIN).toISOString() });
  const r = owner(run([w], 200).wakes);
  assert.deepEqual([r[0]!.to, (Date.parse(r[0]!.at) - t0) / MIN], ["coord-1", 135], "the date came and nothing moved it: its agent hears it");
  updateObligation(w, { id: o.id, status: "waiting", evidence: "Still cooling", caller: "coord-1", now: t0 + MIN } as never);
  assert.equal(o.recheckChosen, o.recheckAt, "a later update that names no date keeps the chosen one");
  updateObligation(w, { id: o.id, status: "waiting", evidence: "Still cooling", caller: "coord-1", now: t0 + 121 * MIN } as never);
  assert.equal(o.recheckChosen, undefined, "past it, the default date takes over and isn't chosen");
});

test("a-waiting-task-is-not-stopped: a PR that starts to need its author gets a full stop time, then its own agent first", () => {
  const p = pr(); Object.assign(p.snapshot!, { state: "OPEN", complete: true, draft: false, failedChecks: [], checksPending: false, conflict: false, threads: [] });
  const w = shape({}, [{ ...shape().obligations[0]!, afterPrs: [p.key] }]); w.prs = [p];
  const { wakes } = run(at => { p.snapshot!.failedChecks = at < t0 + 16 * MIN || at >= t0 + 60 * MIN ? ["test"] : []; return [w]; }, 100);
  assert.deepEqual(wakes.filter(x => x.kind === "owner").map(x => [x.to, (Date.parse(x.at) - t0) / MIN]), [["coord-1", 15], ["coord-1", 75]]);
});

test("a-stopped-task-wakes-its-owner: the main agent's list names each task once, and only what is new", () => {
  const late = task("task-cc33dd44", { workingAgentId: "coord-2" });
  // coord-1's task is quiet from the start; coord-2's works until minute 200. The main agent looks for 5 minutes at 30.
  const ws = (at: number) => [shape({ "main-1": { title: "Main", state: at >= t0 + 30 * MIN && at < t0 + 35 * MIN ? "working" : "idle" }, "coord-2": { title: "Coordinator Sol", state: at < t0 + 200 * MIN && at >= t0 + 20 * MIN ? "working" : "idle", parentAgentId: "main-1" } }, [...shape().obligations, late])];
  const lists = run(ws, 600).wakes.filter(x => x.kind === "nothing-moves");
  assert.deepEqual(lists.map(l => [(Date.parse(l.at) - t0) / MIN, l.tasks.map(x => x.taskId)]), [[15, ["task-aa11bb22", "task-cc33dd44"]], [215, ["task-cc33dd44"]]]);
  assert.match(lists[1]!.text, /any of this workspace's 2 open tasks/); assert.match(lists[1]!.text, /You heard about the other 1 before\./);
});

test("the wake text never reads as stop, in any form", () => {
  const ws = [shape(), shape({ "build-1": { title: "Builder Fen", state: "closed", parentAgentId: "coord-1", jobEnded: true } }, undefined, "ws-moss")];
  const { wakes } = run(ws, 200);
  assert.ok(wakes.length >= 3);
  for (const w of wakes) {
    assert.doesNotMatch(w.text, /\bstop|\bhalt|\bquit|\bcease|\bpause/i, w.text);
    assert.match(w.text, /continue it|Pick it back up/);
  }
});

test("dry run and the switch to live: the book never carries dry-run wakes into live sends", () => {
  const dry = run([shape()], 20, WAKE_DEFAULTS);
  assert.equal(WAKE_DEFAULTS.dryRun, true, "ships as a shadow");
  assert.equal(dry.book.mode, "dry-run");
  assert.ok(dry.wakes.length > 0, "the dry run plans the same wakes (the worker logs them instead of sending)");
  const after = planWakes([shape()], dry.book, live, t0 + 21 * MIN);
  assert.equal(after.book.mode, "live");
  assert.equal(after.book.tasks["ws-lark:task-aa11bb22"]!.level, 0, "a fresh book: the live clock starts again");
  assert.deepEqual(after.wakes, []);
});

test("settings: defaults, a change merged, a default value leaves the file; workspace_status wakes", () => {
  assert.deepEqual(wakeSettings(undefined), WAKE_DEFAULTS);
  assert.deepEqual(wakeSettings({ dry_run: false, per_hour: 5 }), { ...WAKE_DEFAULTS, dryRun: false, perHour: 5 });
  assert.deepEqual(mergeWakeSettings({ per_hour: 5 }, { dry_run: false }), { per_hour: 5, dry_run: false });
  assert.equal(mergeWakeSettings({ dry_run: false }, { dry_run: true }), undefined);
  const { book } = run([shape()], 20, WAKE_DEFAULTS);
  const view = wakesView(book, "ws-lark", shape().taskAgents as never);
  assert.equal(view.length, 1);
  assert.equal(view[0]!.id, "task-aa1");
  assert.deepEqual(view[0]!.lastWake, { at: new Date(t0 + 15 * MIN).toISOString(), to: "Coordinator Reed", dryRun: true });
  // Off with What moves a task: nothing is read, nothing is planned.
  const off = shape(); off.taskMovers = false;
  assert.deepEqual(run([off], 60).wakes, []);
});

test("the worker: dry run logs every wake (whom, task, words) and sends nothing; live queues one wake message", async t => {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tempDir } = await import("./support/store-temp-dir");
  const { TaskWakes, WAKE_LOG } = await import("../server/task-wakes");
  const dir = await tempDir(t, "follow-wakes-");
  let now = t0; let settings: WakeSettings = WAKE_DEFAULTS; let on = true;
  let ws = [shape()];
  let agent: { status: string; archived: boolean } | null = { status: "idle", archived: false };
  const wakes = new TaskWakes(dir, { snapshot: async () => ({ workspaces: ws }) as never, enabled: async () => on, settings: async () => settings, agent: async () => agent, now: () => now });
  const enqueued: { id: string; kind: string; text: string; ref: Record<string, string> }[] = [];
  let channel: { resolve: (i: unknown) => Promise<unknown> } | null = null;
  wakes.attachQueue({ enqueue: (i: never) => { enqueued.push(i); return i; }, register: (_k: string, c: never) => { channel = c; } } as never);
  const pass = async (minutes: number) => { for (let m = 0; m < minutes; m++) { now += MIN; await wakes.evaluate(); } };
  await wakes.evaluate(); await pass(16);
  assert.equal(enqueued.length, 0, "dry run sends nothing");
  const log = (await readFile(join(dir, WAKE_LOG), "utf8")).trim().split("\n").map(l => JSON.parse(l));
  const owner = log.find(l => l.event === "wake" && l.kind === "owner");
  assert.equal(owner.dryRun, true);
  assert.equal(owner.to, "coord-1"); assert.equal(owner.toTitle, "Coordinator Reed");
  assert.deepEqual(owner.tasks.map((x: { id: string }) => x.id), ["task-aa11bb22"]);
  assert.match(owner.text, /^Follow-up: task task-aa1/);
  assert.equal(log.filter(l => l.event === "wake").length, 2, "the owner wake and the nothing-moves list, once each");
  assert.deepEqual((await wakes.view("ws-lark", ws[0]!.taskAgents as never))[0]!.lastWake?.dryRun, true);
  // The switch off: nothing is planned or logged.
  on = false; const before = log.length; await pass(60);
  assert.equal((await readFile(join(dir, WAKE_LOG), "utf8")).trim().split("\n").length, before);
  // Live: a fresh book, then one queued wake at 15 minutes.
  on = true; settings = { ...WAKE_DEFAULTS, dryRun: false };
  await pass(16);
  const queued = enqueued.filter(i => i.ref.agentId === "coord-1");
  assert.equal(queued.length, 1); assert.equal(queued[0]!.kind, "wake");
  // At send time: a running turn waits, an archived agent cancels, a task that moved again cancels.
  const item = { ...queued[0]!, state: "queued" };
  agent = { status: "running", archived: false };
  assert.deepEqual(await channel!.resolve(item), { defer: "waits for the agent's turn to end" });
  agent = { status: "closed", archived: false };
  assert.deepEqual(await channel!.resolve(item), { target: { workspaceId: "ws-lark", recipients: ["coord-1"] } }, "a closed agent is reopened by the send: owed work");
  agent = { status: "idle", archived: true };
  assert.ok("cancel" in (await channel!.resolve(item) as object));
  agent = { status: "idle", archived: false };
  ws = [shape({ "build-1": { title: "Builder Fen", state: "working", parentAgentId: "coord-1" } })];
  assert.ok("cancel" in (await channel!.resolve(item) as object), "its task moves again");
});
