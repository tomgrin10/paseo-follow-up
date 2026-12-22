import { testStore, rm, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { queueEngine } from "./support/queue";
import { Engine, type Gateway, type Runtime } from "../server/engine";
import { Store } from "../server/store";
import { ScheduledTasks, NOT_SENT, NO_ROOM, STARTING_MS, scheduledItemId, type ScheduledAgent } from "../server/scheduled-tasks";
import { updateObligation } from "../server/obligations";
import { tasksFor } from "../server/tasks";
import { atLabel, clockLabel, lateReason, storedTrigger, taskTriggerInputSchema, SCHEDULED_HEADER } from "../shared/task-trigger";
import { taskDue } from "../shared/task-due";
import { taskViewRow } from "../shared/task-view";
import { liveLine } from "../shared/attention";
import { QUEUE_KINDS } from "../shared/queue";
import { DaemonDirectory } from "../server/directory";
import type { Daemon, withDaemon } from "../server/daemon";
import type { Obligation, Workspace } from "../shared/model";
import { clock, workspace } from "./fixtures";

// a-scheduled-task-arrives-once-at-its-time (invariant 121). Agents that wanted to hear back at a time ("recheck the
// registry PR at 12:15") used a separate defer plugin other Follow-up users don't have, or a sleep loop. A task's
// trigger can now be a time: it goes to the main agent once, at that time, Auto-send on or off.

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const timed = (at: number, patch: Partial<Obligation> = {}): Obligation => ({ id: "registry", title: "Recheck the registry publish", status: "waiting", afterPrs: [], evidence: "Published 1.4.0; the CDN lags.", enable_follow_up: true, revision: 0, trigger: { event: "at", delayDays: 0, at: iso(at) }, ...patch });

async function fixture(t: { after: (f: () => Promise<void>) => void }, w: Workspace, o: { agent?: (id: string) => ScheduledAgent; now?: number; held?: () => { from: number; to: number | null }[]; hold?: () => "constrained" | "critical" | null; loaded?: (id: string) => boolean | Promise<boolean> } = {}) {
  const root = fileTempDir("follow-scheduled-");
  const store = testStore(Store, root); await store.mutate(s => { s.workspaces.push(w); });
  t.after(() => rm(root, { recursive: true, force: true }));
  let now = o.now ?? clock; let agent = o.agent ?? (() => ({ status: "idle", archived: false, workspaceId: w.id }));
  const runtime: Runtime = { busy: false, reason: null, archived: false };
  const sends: string[] = []; const reads: string[] = [];
  const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "recovery-agent", contextPath: "/fixture/recovery.json" }), discover: async () => { reads.push("discover"); return [{ id: w.id, agentId: w.mainAgentId, title: w.title, cwd: "/w", active: true }] as never; }, observe: async () => { reads.push("agent"); return runtime; }, send: async (_w, _b, text) => { sends.push(text); }, label: async () => undefined };
  const github = { observe: async (prs: { key: string }[]) => (reads.push("github"), new Map(prs.map(p => [p.key, { snapshot: { ...w.prs.find(x => x.key === p.key)!.snapshot!, observedAt: iso(now) }, error: null }]))) };
  const build = () => {
    const startedAt = now;
    const engine = new Engine(store, github as never, gateway, () => now);
    const scheduled = new ScheduledTasks({ snapshot: () => store.snapshot(), mutateWorkspace: (id, work) => store.mutateWorkspace(id, work), agent: async id => agent(id), running: () => ({ startedAt, held: o.held?.() ?? [] }), hold: () => o.hold?.() ?? null, loaded: async id => { reads.push(`loaded:${id}`); return o.loaded?.(id) ?? true; }, now: () => now });
    engine.scheduledTasks = scheduled;
    return { engine, scheduled };
  };
  let { engine, scheduled } = build();
  const q = await queueEngine(engine, gateway, root);
  scheduled.attachQueue(q.queue);
  // What was enqueued, as enqueued (a sent item keeps only its record in the queue's short tail, without its text).
  const enqueued: ReturnType<typeof q.queue.enqueue>[] = [];
  const enqueue = q.queue.enqueue.bind(q.queue);
  q.queue.enqueue = input => { const item = enqueue(input); if (item.kind === "scheduled" && !enqueued.some(i => i.id === item.id)) enqueued.push({ ...item }); return item; };
  const items = () => enqueued;
  return {
    store, sends, reads, items, queue: q.queue, timers: q.timers, delivered: q.delivered, get engine() { return engine; }, get scheduled() { return scheduled; },
    get: async () => (await store.snapshot()).workspaces[0],
    advance: (ms: number) => { now += ms; }, at: () => now,
    setAgent: (f: (id: string) => ScheduledAgent) => { agent = f; },
    /** A worker restart: a new engine and evaluator on the same store and queue. */
    restart: async () => { ({ engine, scheduled } = build()); engine.attachQueue(q.queue); scheduled.attachQueue(q.queue); },
  };
}

test("a time trigger is stored in UTC from an ISO time with its offset or inMinutes, and refused when it would guess", () => {
  const now = clock;
  assert.deepEqual(storedTrigger({ event: "at", delayDays: 0, inMinutes: 30 }, undefined, now), { event: "at", delayDays: 0, at: iso(now + 30 * MIN) });
  assert.equal(storedTrigger({ event: "at", delayDays: 0, at: "2026-01-01T14:15:00+02:00" }, undefined, now)!.at, "2026-01-01T12:15:00.000Z");
  assert.throws(() => storedTrigger({ event: "at", delayDays: 0, at: "2026-01-01T12:15:00" }, undefined, now), /offset/, "no offset: the zone would be a guess");
  assert.throws(() => storedTrigger({ event: "at", delayDays: 0, at: "12:15" }, undefined, now), /offset/);
  assert.throws(() => storedTrigger({ event: "at", delayDays: 0 }, undefined, now), /at .*or inMinutes/);
  assert.throws(() => storedTrigger({ event: "at", delayDays: 0, at: iso(now + 10 * MIN), inMinutes: 5 }, undefined, now), /not both/);
  assert.throws(() => storedTrigger({ event: "at", delayDays: 0, at: iso(now - MIN) }, undefined, now), /already here or past/);
  assert.throws(() => storedTrigger({ event: "at", delayDays: 0, at: iso(now + 31 * 86_400_000) }, undefined, now), /at most 30 days/);
  assert.throws(() => storedTrigger({ event: "at", delayDays: 2, inMinutes: 5 }, undefined, now), /no delayDays/);
  assert.throws(() => storedTrigger({ event: "merge", delayDays: 0, inMinutes: 5 }, undefined, now), /go with event "at"/);
  assert.equal(taskTriggerInputSchema.strict().safeParse({ event: "at", sentAt: iso(now) }).success, false, "sentAt is Follow-up's, never an input");
  // Passing the same time back (an update that keeps its trigger) keeps whether it went out, even once it's past.
  const sent = { event: "at" as const, delayDays: 0, at: iso(now - MIN), queuedAt: iso(now - MIN), sentAt: iso(now - MIN) };
  assert.equal(storedTrigger({ event: "at", delayDays: 0, at: sent.at }, sent, now), sent);
});

test("update_obligation takes a time trigger with no PRs, and an ordinary update keeps it", () => {
  const w = workspace({ prs: [] });
  const o = updateObligation(w, { title: "Recheck the registry publish", status: "waiting", trigger: { event: "at", delayDays: 0, inMinutes: 45 }, now: clock });
  assert.equal(o.enable_follow_up, true); assert.equal(o.trigger?.at, iso(clock + 45 * MIN));
  o.trigger!.queuedAt = iso(clock + 45 * MIN);
  updateObligation(w, { id: o.id, title: o.title, status: "waiting", evidence: "Still lagging", now: clock + 50 * MIN });
  assert.equal(o.trigger?.queuedAt, iso(clock + 45 * MIN), "an update that leaves the trigger out never re-arms it");
  updateObligation(w, { id: o.id, title: o.title, status: "waiting", trigger: { event: "at", delayDays: 0, inMinutes: 30 }, now: clock + 50 * MIN });
  assert.deepEqual(o.trigger, { event: "at", delayDays: 0, at: iso(clock + 80 * MIN) }, "a new time is a new send");
});

test("a time trigger fires once at its time, never before, as one scheduled message to the main agent", async t => {
  const f = await fixture(t, workspace({ obligations: [timed(clock + 5 * MIN)] }));
  await f.engine.tick(); assert.equal(f.items().length, 0);
  f.advance(5 * MIN - 1_000); await f.engine.tick();
  assert.equal(f.items().length, 0, "a second early is early");
  assert.equal(tasksFor(await f.get(), f.at()).length, 0, "never a batch: it isn't a repair or a now/merge/deploy task");
  f.advance(1_000); await f.engine.tick();
  assert.equal(f.items().length, 1);
  const item = f.items()[0];
  assert.equal(item.id, scheduledItemId("workspace", "registry", iso(clock + 5 * MIN)));
  assert.equal(item.ref.agentId, "main-agent");
  assert.equal(item.text.split("\n")[0], `${SCHEDULED_HEADER} registry, set for ${iso(clock + 5 * MIN)}: Recheck the registry publish`, "the agent reads the time as ISO with its offset");
  assert.match(item.text, /Where it stood: Published 1\.4\.0/);
  assert.equal((await f.get()).obligations[0].trigger?.queuedAt, iso(clock + 5 * MIN));
  f.advance(MIN); await f.engine.tick(); f.advance(MIN); await f.engine.tick();
  assert.equal(f.items().length, 1, "once");
  assert.equal(f.scheduled.fired.length, 1);
  assert.ok(QUEUE_KINDS.includes("scheduled"));
});

test("Auto-send off still delivers a time trigger, and still holds now, merge and deploy for the developer's Send", async t => {
  const now: Obligation = { id: "now", title: "Post the progress note", status: "pending", afterPrs: [], evidence: "", enable_follow_up: true, revision: 0, trigger: { event: "now", delayDays: 0 } };
  const f = await fixture(t, workspace({ enable_auto_sends: false, prs: [], obligations: [timed(clock + MIN), now] }));
  f.advance(MIN); await f.engine.tick(); f.advance(61_000); await f.engine.tick();
  assert.equal(f.items().length, 1, "the time trigger went to the queue");
  const w = await f.get();
  assert.deepEqual(w.batches.map(b => [b.state, b.tasks.map(t => t.target)]), [["pending", ["now"]]], "the now task waits as a batch for Send");
  assert.equal(f.sends.length, 0, "and nothing auto-sent it");
});

test("a closed agent receives its requested time trigger once after idle unload", async t => {
  const f = await fixture(t, workspace({ obligations: [timed(clock + 65 * MIN)] }), { agent: () => ({ status: "closed", archived: false, workspaceId: "workspace" }) });
  f.advance(65 * MIN); await f.engine.tick(); await f.engine.tick();
  assert.equal(f.delivered.length, 1);
  assert.deepEqual(f.delivered[0].target.recipients, ["main-agent"]);
  assert.ok((await f.get()).obligations[0].trigger?.sentAt);
  assert.equal((await f.get()).obligations[0].trigger?.notSent, undefined);
});

test("an archived or gone agent gets nothing, and the task row says why", async t => {
  for (const [agent, why] of [[{ status: "closed", archived: true }, NOT_SENT.archived], [null, NOT_SENT.archived]] as const) {
    const f = await fixture(t, workspace({ obligations: [timed(clock + MIN)] }), { agent: () => agent && { ...agent, workspaceId: "workspace" } });
    f.advance(MIN); await f.engine.tick();
    assert.equal(f.items().length, 0, JSON.stringify(agent));
    const w = await f.get();
    assert.equal(w.obligations[0].trigger?.notSent, why);
    assert.equal(taskViewRow(w.obligations[0], w, {}, f.at()).meta, `Didn't go out · ${why}`);
    f.advance(MIN); await f.engine.tick(); assert.equal(f.items().length, 0, "and never later");
  }
});

test("at send time the channel waits for a running turn, reopens a closed agent and cancels for an archived agent, and the row mirrors the message", async t => {
  const f = await fixture(t, workspace({ obligations: [timed(clock + MIN)] }));
  f.advance(MIN); await f.engine.tick();
  const item = f.items()[0];
  const channel = (f.scheduled as unknown as { queue: { channels: Map<string, { resolve: (i: unknown) => Promise<unknown>; project: (i: unknown) => Promise<void> }> } }).queue.channels.get("scheduled")!;
  f.setAgent(() => ({ status: "running", archived: false, workspaceId: "workspace" }));
  assert.deepEqual(await channel.resolve({ ...item, state: "queued" }), { defer: "waits for the agent's turn to end" });
  f.setAgent(() => ({ status: "idle", archived: false, workspaceId: "workspace" }));
  assert.deepEqual(await channel.resolve({ ...item, state: "queued" }), { target: { workspaceId: "workspace", recipients: ["main-agent"] } }, "idle, loaded or not: it asked for this message");
  f.setAgent(() => ({ status: "closed", archived: false, workspaceId: "workspace" }));
  assert.deepEqual(await channel.resolve({ ...item, state: "queued" }), { target: { workspaceId: "workspace", recipients: ["main-agent"] } });
  f.setAgent(() => ({ status: "closed", archived: true, workspaceId: "workspace" }));
  assert.deepEqual(await channel.resolve({ ...item, state: "queued" }), { cancel: NOT_SENT.archived });
  await channel.project({ ...item, state: "sent", envelope: { messageId: item.messageId, to: "main-agent", at: iso(clock + MIN + 2_000) } });
  let w = await f.get();
  assert.equal(w.obligations[0].trigger?.sentAt, iso(clock + MIN + 2_000));
  assert.equal(atLabel(w.obligations[0].trigger!, clock + MIN, "UTC"), "Sent 10:01");
  await channel.project({ ...item, state: "cancelled", reason: NOT_SENT.archived });
  w = await f.get(); assert.equal(w.obligations[0].trigger?.notSent, NOT_SENT.archived);
});

test("a worker down at the time fires once, late, on its first pass, and a second restart sends nothing more", async t => {
  const f = await fixture(t, workspace({ obligations: [timed(clock + MIN)] }));
  f.advance(25 * MIN); await f.restart(); await f.engine.tick();
  assert.equal(f.items().length, 1);
  assert.match(f.items()[0].text, new RegExp(`set for ${iso(clock + MIN)} \\(late: it went out at ${iso(clock + 25 * MIN)}, because Follow-up only started at ${iso(clock + 25 * MIN)}\\): `));
  await f.restart(); await f.engine.tick(); f.advance(MIN); await f.engine.tick();
  assert.equal(f.items().length, 1, "once across restarts");
});

test("a late message held by a busy machine says so, never that Follow-up was down", async t => {
  // 2026-12-22: the governor held every pass over a due time; the message blamed a worker that was up.
  const held: { from: number; to: number | null }[] = [];
  const f = await fixture(t, workspace({ obligations: [timed(clock + 41 * MIN)] }), { held: () => held, hold: () => held.at(-1)?.to === null ? "constrained" : null, loaded: () => false });
  f.advance(40 * MIN); held.push({ from: f.at(), to: null }); f.engine.paused = () => true;
  f.advance(MIN); await f.engine.tick({ background: true }); f.advance(8 * MIN); await f.engine.tick({ background: true });
  assert.equal(f.items().length, 0, "held: its agent isn't loaded");
  held[0].to = f.at(); f.engine.paused = () => false; f.advance(MIN / 2); await f.engine.tick({ background: true });
  assert.equal(f.items().length, 1);
  assert.match(f.items()[0].text, new RegExp(`\\(late: it went out at ${iso(f.at())}, because the machine was short on memory or CPU\\): `));
  assert.doesNotMatch(f.items()[0].text, /down|started/);
});

test("a late message whose delay nothing explains gives no reason", async t => {
  const f = await fixture(t, workspace({ obligations: [timed(clock + MIN)] }));
  f.advance(MIN); f.setAgent(() => { throw new Error("Paseo unreachable"); }); await f.engine.tick();
  f.advance(9 * MIN); f.setAgent(() => ({ status: "idle", archived: false, workspaceId: "w" })); await f.engine.tick();
  assert.match(f.items()[0].text, new RegExp(`\\(late: it went out at ${iso(f.at())}\\): `));
});

test("the reason for a late message is only what accounts for the delay", () => {
  const at = clock, late = (startedMin: number, held: [number, number | null][], nowMin: number) => lateReason(at, clock + nowMin * MIN, { startedAt: clock + startedMin * MIN, held: held.map(([from, to]) => ({ from: clock + from * MIN, to: to === null ? null : clock + to * MIN })) });
  const down = (min: number) => `Follow-up only started at ${iso(clock + min * MIN)}`, busy = "the machine was short on memory or CPU";
  assert.equal(late(-90, [[-30, -20]], 13), null, "a hold that ended before the time explains nothing");
  assert.equal(late(-90, [[-1, 3]], 13), null, "a short hold doesn't explain a long delay");
  assert.equal(late(-90, [[-1, 4], [4.5, 9], [9.2, 12.5]], 13), busy, "holds a few seconds apart add up");
  assert.equal(late(-90, [[-1, null]], 13), busy, "a hold still open counts up to now");
  assert.equal(late(20, [], 20.5), down(20));
  assert.equal(late(20, [[20.1, 20.4]], 21), down(20), "seconds of a hold aren't the reason");
  assert.equal(late(20, [], 40), null, "up for 20 minutes: having started late isn't the whole story");
  assert.equal(late(20, [[21, 40]], 41), `${down(20)} and ${busy}`);
  assert.equal(late(0.5, [[1, 13]], 13), busy, "a reload around the time isn't the reason");
});

/** A held machine over a due time: `hold` sets the level, as the governor does with Engine.paused. */
async function heldFixture(t: Parameters<typeof fixture>[0], w: Workspace, o: { loaded?: (id: string) => boolean | Promise<boolean>; agent?: (id: string) => ScheduledAgent } = {}) {
  let level: "constrained" | "critical" | null = null; const held: { from: number; to: number | null }[] = [];
  const f = await fixture(t, w, { ...o, hold: () => level, held: () => held });
  return Object.assign(f, { hold: (next: typeof level) => {
    if (next && !level) held.push({ from: f.at(), to: null });
    if (!next && held.length) held[held.length - 1].to = f.at();
    level = next; f.engine.paused = () => level !== null;
  } });
}

test("a constrained machine: a reminder goes to a loaded agent at its time, and the held pass does nothing else", async t => {
  const f = await heldFixture(t, workspace({ obligations: [timed(clock + 3 * MIN)] }));
  await f.engine.tick({ background: true });
  f.hold("constrained"); f.reads.length = 0;
  f.advance(2 * MIN); await f.engine.tick({ background: true });
  assert.deepEqual([f.items().length, f.reads], [0, []], "nothing due: nothing is read");
  f.advance(MIN); await f.engine.tick({ background: true });
  assert.equal(f.items().length, 1); assert.equal(f.delivered.length, 1, "delivered during the hold");
  assert.doesNotMatch(f.items()[0].text, /late/);
  const main = (await f.get()).mainAgentId!;
  assert.deepEqual([...new Set(f.reads)], [`loaded:${main}`], "no discovery, agent observation or GitHub read");
});

test("a constrained machine: an unloaded agent's reminder waits for the hold to end, and says why it is late", async t => {
  const f = await heldFixture(t, workspace({ obligations: [timed(clock + MIN)] }), { loaded: () => false, agent: () => ({ status: "closed", archived: false, workspaceId: "w" }) });
  f.hold("constrained"); f.advance(MIN); await f.engine.tick({ background: true }); f.advance(7 * MIN); await f.engine.tick({ background: true });
  assert.equal(f.items().length, 0); assert.equal((await f.get()).obligations[0].trigger?.queuedAt, undefined, "still due, not marked");
  f.hold(null); await f.engine.tick({ background: true });
  assert.equal(f.delivered.length, 1, "it reopens the agent once the machine has room");
  assert.match(f.items()[0].text, /because the machine was short on memory or CPU\)/);
});

test("a critical machine holds every reminder, a loaded agent's too", async t => {
  let looked = 0;
  const f = await heldFixture(t, workspace({ obligations: [timed(clock + MIN)] }), { agent: () => { looked++; return { status: "idle", archived: false, workspaceId: "w" }; } });
  f.hold("critical"); f.reads.length = 0; f.advance(2 * MIN); await f.engine.tick({ background: true });
  assert.deepEqual([f.items().length, f.reads, looked], [0, [], 0], "not even its agent is looked at");
  f.hold("constrained"); await f.engine.tick({ background: true });
  assert.equal(f.delivered.length, 1);
});

test("a constrained machine starts one reminder at a time, across workspaces", async t => {
  const status: Record<string, string> = {};
  const f = await heldFixture(t, workspace({ obligations: [timed(clock + MIN)] }), { agent: id => ({ status: status[id] ?? "idle", archived: false, workspaceId: "w" }) });
  const first = (await f.get()).mainAgentId!;
  await f.store.mutate(s => { s.workspaces.push(workspace({ id: "other", mainAgentId: "other-agent", obligations: [timed(clock + MIN, { id: "second", title: "Second" })] })); });
  const to = () => f.delivered.map(d => d.to);
  f.hold("constrained"); f.advance(MIN); await f.engine.tick({ background: true }); await f.engine.tick({ background: true });
  assert.deepEqual(to(), [first], "its agent hasn't had time to start");
  status[first] = "running"; f.advance(STARTING_MS); await f.engine.tick({ background: true });
  assert.deepEqual(to(), [first], "its agent is on it");
  status[first] = "idle"; f.advance(MIN / 4); await f.engine.tick({ background: true });
  assert.deepEqual(to(), [first, "other-agent"], "the next goes once that turn is over");
});

test("a constrained machine: a reminder that waits for a turn takes no place, and an old hold's place is gone", async t => {
  const status: Record<string, string> = {};
  const f = await heldFixture(t, workspace({ obligations: [timed(clock + MIN), timed(clock + 5 * MIN, { id: "later" })] }), { agent: id => ({ status: status[id] ?? "idle", archived: false, workspaceId: "w" }) });
  const first = (await f.get()).mainAgentId!; status[first] = "running";
  await f.store.mutate(s => { s.workspaces.push(workspace({ id: "other", mainAgentId: "other-agent", obligations: [timed(clock + MIN, { id: "second" })] })); });
  f.hold("constrained"); f.advance(MIN); await f.engine.tick({ background: true });
  assert.deepEqual(f.delivered.map(d => d.to), ["other-agent"], "the other agent's goes in the same pass");
  // The hold ends and a new one starts while that agent works on something else: it isn't starting a reminder any more.
  f.hold(null); status[first] = "idle"; await f.queue.retry(f.items().find(i => i.ref.agentId === first)!.id); await f.queue.idle();
  status["other-agent"] = "running"; f.advance(4 * MIN); f.hold("constrained"); await f.engine.tick({ background: true });
  assert.deepEqual(f.delivered.map(d => d.to), ["other-agent", first, first]);
});

test("a reminder queued behind a turn asks again when it goes: critical, or an agent unloaded since, waits", async t => {
  let loaded = true, status = "running";
  const f = await heldFixture(t, workspace({ obligations: [timed(clock + MIN)] }), { loaded: () => loaded, agent: () => ({ status, archived: false, workspaceId: "w" }) });
  f.hold("constrained"); f.advance(MIN); await f.engine.tick({ background: true });
  const id = f.items()[0].id, again = async () => { await f.queue.retry(id); await f.queue.idle(); return f.queue.get(id)!; };
  assert.match(f.queue.get(id)!.reason!, /turn to end/);
  status = "idle"; f.hold("critical"); assert.equal((await again()).reason, NO_ROOM);
  f.hold("constrained"); status = "closed"; loaded = false; assert.equal((await again()).reason, NO_ROOM);
  assert.equal(f.delivered.length, 0);
  f.hold(null); await again(); assert.equal(f.delivered.length, 1);
});

/** Paseo's own directory over a fake daemon whose agents the test changes; `fetched` are the single-agent reads. */
async function paseo(ids: string[]) {
  const rows = new Map(ids.map(id => [id, { id, title: id, status: "idle", activeTurn: null, archivedAt: null, labels: {}, workspaceId: "w", pendingPermissions: [] } as Record<string, unknown>]));
  const fetched: string[] = []; const down = new Set<string>();
  const page = { hasMore: false, nextCursor: null };
  const client = {
    fetchAgents: async () => ({ entries: [...rows.values()].map(r => ({ agent: { ...r } })), pageInfo: page }), fetchWorkspaces: async () => ({ entries: [], pageInfo: page }), listProjects: async () => ({ projects: [] }),
    fetchAgent: async (id: string) => { if (down.has(id)) throw new Error("Paseo is down"); fetched.push(id); const r = rows.get(id); return r ? { agent: { ...r } } : null; },
  } as unknown as Daemon;
  const directory = new DaemonDirectory((async work => work(client)) as typeof withDaemon, () => clock);
  directory.tickStarted(); await directory.read({ fresh: "agents" });
  return { rows, fetched, down, directory, loaded: (id: string) => directory.loadedNow(id), agent: (id: string): ScheduledAgent => {
    const a = directory.cached(id);
    if (!a) throw new Error("not read while the machine is busy");
    return { status: a.status, archived: !!a.archivedAt, workspaceId: "w" };
  } };
}
const twoAgents = async (f: Awaited<ReturnType<typeof heldFixture>>) => f.store.mutate(s => { s.workspaces.push(workspace({ id: "other", mainAgentId: "other-agent", obligations: [timed(clock + MIN, { id: "second" })] })); });
const MAIN = workspace({}).mainAgentId;

test("an agent Paseo unloaded during the hold isn't reopened, though the last list before the hold had it loaded", async t => {
  const p = await paseo([MAIN]);
  const f = await heldFixture(t, workspace({ obligations: [timed(clock + MIN)] }), { loaded: p.loaded, agent: p.agent });
  f.hold("constrained");
  const row = p.rows.get(MAIN)!; delete row.activeTurn;
  f.advance(20 * MIN); await f.engine.tick({ background: true });
  assert.deepEqual([f.items().length, p.fetched], [0, [MAIN]], "Paseo was asked, not the list");
  await f.engine.tick({ background: true });
  assert.deepEqual(p.fetched, [MAIN], "and once: the list knows now");
  f.hold(null); await f.engine.tick({ background: true });
  assert.equal(f.delivered.length, 1);
});

for (const relisted of [true, false]) test(`a constrained machine: an agent gone after its reminder frees the place for the next (${relisted ? "listed again since" : "still listed as running"})`, async t => {
  const p = await paseo([MAIN, "other-agent"]);
  const f = await heldFixture(t, workspace({ obligations: [timed(clock + MIN)] }), { loaded: p.loaded, agent: p.agent });
  await twoAgents(f);
  f.hold("constrained"); f.advance(MIN); await f.engine.tick({ background: true });
  p.directory.turnStarted({ id: MAIN } as never, "turn"); p.rows.delete(MAIN);
  if (relisted) { p.directory.tickStarted(); await p.directory.read({ fresh: "agents" }); }
  f.advance(STARTING_MS / 2); await f.engine.tick({ background: true });
  assert.deepEqual(f.delivered.map(d => d.to), [MAIN], "it still gets its time to start");
  f.advance(STARTING_MS / 2); await f.engine.tick({ background: true });
  assert.deepEqual(f.delivered.map(d => d.to), [MAIN, "other-agent"]);
});

test("a constrained machine: a failed turn frees the place, though the list says running; a Paseo that doesn't answer keeps it", async t => {
  const p = await paseo([MAIN, "other-agent"]);
  const f = await heldFixture(t, workspace({ obligations: [timed(clock + MIN)] }), { loaded: p.loaded, agent: p.agent });
  await twoAgents(f);
  f.hold("constrained"); f.advance(MIN); await f.engine.tick({ background: true });
  p.directory.turnStarted({ id: MAIN } as never, "turn"); p.directory.turnEnded({ id: MAIN } as never, { kind: "failed" });
  assert.equal(p.directory.cached(MAIN)!.status, "running");
  p.down.add(MAIN); // only the first agent's read fails: the second's own check isn't what keeps it waiting
  f.advance(STARTING_MS); await f.engine.tick({ background: true });
  assert.deepEqual(f.delivered.map(d => d.to), [MAIN]);
  p.down.delete(MAIN); await f.engine.tick({ background: true });
  assert.deepEqual(f.delivered.map(d => d.to), [MAIN, "other-agent"]);
});

test("a constrained machine: reminders due together for one agent go in one message, and hold one place", async t => {
  const status: Record<string, string> = {};
  const f = await heldFixture(t, workspace({ obligations: [timed(clock + MIN), timed(clock + MIN, { id: "with-it", title: "Goes with it" }), timed(clock + 2 * MIN, { id: "after", title: "Due during the turn" })] }), { agent: id => ({ status: status[id] ?? "idle", archived: false, workspaceId: "w" }) });
  await twoAgents(f);
  f.hold("constrained"); f.advance(MIN); await f.engine.tick({ background: true });
  assert.deepEqual(f.delivered.map(d => d.to), [MAIN]);
  assert.match(f.delivered[0].text, /Recheck the registry publish[^]*Goes with it/);
  // One queued behind that turn doesn't give the place away.
  status[MAIN] = "running"; f.advance(MIN); await f.engine.tick({ background: true }); await f.engine.tick({ background: true });
  assert.deepEqual(f.delivered.map(d => d.to), [MAIN]);
  status[MAIN] = "idle"; f.advance(MIN / 4); await f.engine.tick({ background: true });
  assert.ok(f.delivered.some(d => d.to === "other-agent"), "the other agent's goes once the turn is over");
});

test("a constrained machine: a second reminder that meets the first one's turn leaves the first its place", async t => {
  const status: Record<string, string> = {}; let starts = false;
  const f = await heldFixture(t, workspace({ obligations: [timed(clock + MIN), timed(clock + MIN + STARTING_MS / 2, { id: "meets-it" })] }), {
    agent: id => ({ status: status[id] ?? "idle", archived: false, workspaceId: "w" }),
    loaded: id => { if (starts && id === MAIN) status[MAIN] = "running"; return true; } });
  f.hold("constrained"); f.advance(MIN); await f.engine.tick({ background: true });
  await twoAgents(f);
  starts = true; f.advance(STARTING_MS / 2); await f.engine.tick({ background: true });
  assert.match(f.queue.get(f.items().find(i => i.ref.obligationId === "meets-it")!.id)!.reason!, /turn to end/);
  f.advance(STARTING_MS); await f.engine.tick({ background: true });
  assert.deepEqual(f.delivered.map(d => d.to), [MAIN]);
});

test("the row, the live line and due by fact read a time trigger in the developer's words", () => {
  const at = Date.parse("2026-01-01T12:15:00Z");
  assert.equal(clockLabel(iso(at), clock, "UTC"), "12:15");
  assert.equal(clockLabel(iso(at + 86_400_000), clock, "UTC"), "tomorrow 12:15");
  assert.equal(clockLabel(iso(at + 3 * 86_400_000), clock, "UTC"), "Jan 4, 12:15");
  assert.equal(clockLabel(iso(at), clock, "Asia/Tokyo"), "21:15", "the developer's zone, not the host's");
  const o = timed(at);
  assert.equal(atLabel(o.trigger!, clock, "UTC"), "Sends 12:15");
  const w = workspace({ prs: [], obligations: [o, { ...timed(at + 3_600_000), id: "later", title: "Later one" }] });
  assert.equal(taskDue(o, w, clock), null, "a pending time trigger is its own clock: no due-by-fact nudge");
  assert.match(taskViewRow(o, w, {}, clock).meta, /^Sends /);
  assert.equal(liveLine(w, clock).text, `Recheck the registry publish · checks back ${clockLabel(iso(at), clock)}`, "the soonest wait names its time");
  const sent = { ...o, trigger: { ...o.trigger!, queuedAt: iso(at), sentAt: iso(at) }, recheckAt: iso(at + 3 * 86_400_000) };
  assert.ok(taskDue(sent, workspace({ prs: [], obligations: [sent] }), at + MIN), "once it went out, due by fact holds the task again");
});

test("the sheet's typed time: a date and time, or just a clock time (today, else tomorrow); its example is never past", async () => {
  const { parseLocalTime, atProblem, localTimeText, atChoices } = await import("../shared/task-trigger");
  const now = new Date(2026, 0, 1, 10, 0).getTime();
  assert.equal(parseLocalTime("2026-01-01 12:15", now), new Date(2026, 0, 1, 12, 15).getTime());
  assert.equal(parseLocalTime("14:30", now), new Date(2026, 0, 1, 14, 30).getTime());
  assert.equal(parseLocalTime("09:30", now), new Date(2026, 0, 2, 9, 30).getTime(), "a time already past today is tomorrow's");
  for (const bad of ["25:00", "2026-02-30 10:00", "next tuesday"]) assert.equal(parseLocalTime(bad, now), null, bad);
  const example = /like (\d{4}-\d\d-\d\d \d\d:\d\d)\./.exec(atProblem(null, now)!)![1];
  assert.equal(atProblem(parseLocalTime(example, now), now), null, "the format example is itself a valid time");
  assert.equal(example, localTimeText(atChoices(now)[2].at));
});

test("an archived workspace cancels a time trigger before enqueue and before send", async t => {
  const f = await fixture(t, workspace({ obligations: [timed(clock + MIN)] }));
  f.advance(MIN); await f.engine.tick();
  const item = f.items()[0];
  const channel = (f.scheduled as unknown as { queue: { channels: Map<string, import("../server/message-queue").Channel> } }).queue.channels.get("scheduled")!;
  await f.store.mutateWorkspace("workspace", w => { w.archived = true; });
  assert.deepEqual(await channel.resolve(item), { cancel: NOT_SENT.workspace });
  await channel.project({ ...item, state: "cancelled", reason: NOT_SENT.workspace });
  assert.equal((await f.get()).obligations[0].trigger?.notSent, NOT_SENT.workspace);
  const g = await fixture(t, workspace({ archived: true, obligations: [timed(clock + MIN)] }));
  g.advance(MIN); await g.scheduled.evaluate();
  assert.equal(g.items().length, 0);
  assert.equal((await g.get()).obligations[0].trigger?.notSent, NOT_SENT.workspace);
});
