import test from "node:test";
import assert from "node:assert/strict";
import { emptyWakeBook, mergeWakeSettings, planWakes, wakeLadder, wakeSettings, wakesView, WAKE_DEFAULTS, type WakeBook, type WakeSettings } from "../shared/task-wakes";
import type { Obligation, Workspace } from "../shared/model";
import { workspace } from "./fixtures";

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

test("a-stopped-task-wakes-its-owner: dead backing for 15 min wakes the coordinator once, with the task", () => {
  const { wakes } = run([shape()], 25);
  // Before F3 nothing was sent at all; now exactly one wake, to the agent that started the idle builder.
  const owner = wakes.filter(w => w.kind === "owner");
  assert.equal(owner.length, 1, JSON.stringify(wakes.map(w => [w.kind, w.to])));
  assert.equal(owner[0]!.to, "coord-1");
  assert.equal(owner[0]!.at, new Date(t0 + 15 * MIN).toISOString(), "at the 15-minute mark, not before");
  assert.match(owner[0]!.text, /task-aa1 "Tidy the task-aa11bb22 pages": nothing has moved it for 15 min; Builder Fen is idle\./);
});

test("a-stopped-task-wakes-its-owner: no answer in 30 min goes one level up, then no more", () => {
  const { wakes, holds } = run([shape()], 180);
  const owner = wakes.filter(w => w.kind === "owner").map(w => [w.to, (Date.parse(w.at) - t0) / MIN]);
  assert.deepEqual(owner, [["coord-1", 15]], "the main agent's step folds into its nothing-moves list");
  const main = wakes.filter(w => w.kind === "nothing-moves").map(w => [w.to, (Date.parse(w.at) - t0) / MIN]);
  assert.deepEqual(main, [["main-1", 15], ["main-1", 135]], "nothing-moves: once per 2 h while it holds");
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
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { TaskWakes, WAKE_LOG } = await import("../server/task-wakes");
  const dir = await mkdtemp(join(tmpdir(), "follow-wakes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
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
