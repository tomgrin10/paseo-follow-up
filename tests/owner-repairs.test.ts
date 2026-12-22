import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { queueEngine } from "./support/queue";
import { Engine, type Gateway, type Runtime } from "../server/engine";
import { ConversationGone } from "../server/delivery";
import { Store } from "../server/store";
import { tasksFor } from "../server/tasks";
import { ACTIVE_SCOPE_MIGRATION } from "../shared/settings";
import { OWNER_READ_MAX_MS, prAgents, type RepairAgent } from "../shared/owner-repairs";
import { messageStrip, ownerStrips } from "../shared/task-rows";
import { coveredByRepair } from "../shared/check-watch";
import { liteHistory } from "../shared/lite-list";
import type { Obligation, Snapshot, Workspace } from "../shared/model";
import { clock, pr, snapshot, workspace } from "./fixtures";

/**
 * a-repair-goes-to-the-prs-agent: what Auto-send would send the main agent about a PR goes to the agent of the open
 * task that registered it, wherever it runs, once per condition. Everything else stays with the main agent.
 */
const iso = (ms: number) => new Date(ms).toISOString();
const KEY = "example/app#40", MINE = "example/app#41";
const task = (patch: Partial<Obligation> = {}): Obligation => ({ id: "a1b2c3d4-docs", title: "Rewrite the setup guide", status: "working", afterPrs: [], evidence: "", enable_follow_up: false, revision: 0, workingAgentId: "docs-agent", updatedAt: iso(clock), ...patch });
const failing = (patch: Partial<Snapshot> = {}) => snapshot({ failedChecks: ["lint"], ...patch });
const lead = (patch: Partial<Workspace> = {}) => workspace({ id: "lead", mainAgentId: "lead-agent", enable_auto_sends: true, obligations: [task()],
  prs: [pr({ key: KEY, number: 40, registeredAgentId: "docs-agent", snapshot: failing() })], ...patch });

async function fixture(t: { after: (f: () => Promise<void>) => void }, ws: Workspace[], max?: number, deliver?: () => void) {
  const root = await tempDir(t, "follow-owner-repairs-");
  const store = testStore(Store, root);
  await store.mutate(s => { s.workspaces.push(...ws); s.migrations = [ACTIVE_SCOPE_MIGRATION]; if (max) s.maxAutoSends = max; });
  let now = clock, reads = true;
  const main: string[] = [], sent: { to: string; workspaceId: string | null; text: string }[] = [];
  const agents = new Map<string, RepairAgent | null | Error>([["docs-agent", { title: "Docs agent", busy: false }], ["api-agent", { title: "API agent", busy: false }]]);
  const gateway: Gateway = {
    prepareRecovery: async () => ({ agentId: "r", contextPath: "/r.json" }),
    observe: async (): Promise<Runtime> => ({ busy: false, mainBusy: null, reason: null, archived: false, mainRecent: true }),
    send: async (_w, _b, text) => { main.push(text); },
    label: async () => {},
    repairAgent: async id => { const a = agents.get(id) ?? null; if (a instanceof Error) throw a; return a; },
  };
  const github = { observe: async (prs: { key: string; snapshot: Snapshot }[]) => new Map(prs.map(p => [p.key, { snapshot: { ...p.snapshot, observedAt: reads ? iso(now) : p.snapshot.observedAt }, error: null }])) };
  const engine = new Engine(store, github as never, gateway, () => now);
  const q = await queueEngine(engine, gateway, root, { deliver: async (target, text) => { deliver?.(); sent.push({ to: target.recipients[0]!, workspaceId: target.workspaceId, text }); return target.recipients[0]!; } });
  const get = async (id = "lead") => (await store.snapshot()).workspaces.find(w => w.id === id)!;
  const tick = async (ms = 61_000) => { now += ms; await engine.tick(); await engine.idle(); await engine.idle(); };
  return { engine, q, main, sent, agents, get, tick, reading: (on: boolean) => { reads = on; }, edit: (work: (w: Workspace) => void, id = "lead") => store.mutateWorkspace(id, w => { work(w); }),
    show: (patch: Partial<Snapshot>, key = KEY) => store.mutateWorkspace("lead", w => { const p = w.prs.find(p => p.key === key)!; p.snapshot = { ...p.snapshot!, ...patch }; }) };
}

test("a PR's own agent is the one open task's agent that registered it, and a list of PRs to wait for is not enough", () => {
  const of = (patch: Partial<Workspace>) => prAgents(lead(patch)).get(KEY);
  const by = (registeredAgentId?: string) => [pr({ key: KEY, number: 40, registeredAgentId, snapshot: failing() })];
  assert.equal(of({}), "docs-agent");
  assert.equal(of({ prs: by("helper"), obligations: [task({ linked: [{ agentId: "helper", title: null, at: iso(clock) }] })] }), "docs-agent", "an agent linked to the task opened it: the task's agent has it");
  assert.equal(of({ prs: by("lead-agent"), obligations: [task({ afterPrs: [KEY] })] }), undefined, "it may only wait for that PR");
  assert.equal(of({ prs: by(undefined) }), undefined);
  assert.equal(of({ obligations: [task({ status: "done" })] }), undefined, "the task is over");
  assert.equal(of({ prs: by("helper"), obligations: ["docs-agent", "api-agent"].map((a, i) => task({ id: `t${i}`, workingAgentId: a, linked: [{ agentId: "helper", title: null, at: iso(clock) }] })) }), undefined, "two agents: ambiguous");
  assert.equal(of({ prRoutes: { [KEY]: { agentId: "docs-agent", workspaceId: "docs", title: null } } }), undefined, "its own workspace repairs it");
  assert.equal(of({ prs: [pr({ key: KEY, number: 40, registeredAgentId: "docs-agent", snapshot: snapshot({ state: "MERGED" }) })] }), undefined);
});

test("the repair goes to the PR's own agent, in whatever workspace it runs, and the main agent hears nothing", async t => {
  const f = await fixture(t, [lead({ prs: [...lead().prs, pr({ key: MINE, number: 41, registeredAgentId: "lead-agent", snapshot: failing() })] })]);
  await f.tick();
  let w = await f.get();
  assert.deepEqual(w.ownerRepairs!.map(r => [r.agentId, r.state, r.tasks.map(x => x.target)]), [["docs-agent", "queued", [KEY]]]);
  assert.deepEqual(w.batches[0]!.tasks.map(x => x.target), [MINE], "the main agent's own PR stays with it");
  assert.equal(coveredByRepair(w, "docs-agent", KEY), true, "its own wait for the checks doesn't say it a second time");
  assert.equal(ownerStrips(w)[0]!.what, "1 repair on #40");
  await f.tick();
  assert.equal(f.sent.length, 1);
  assert.deepEqual([f.sent[0]!.to, f.sent[0]!.workspaceId], ["docs-agent", null]);
  assert.match(f.sent[0]!.text, /Fix required checks on example\/app#40: lint/);
  assert.match(f.sent[0]!.text, /task a1b2c3d4 with update_obligation/);
  assert.doesNotMatch(f.sent[0]!.text, /acknowledge_batch|#41/);
  assert.equal(f.main.length, 1, "the main agent's own repair still goes out, at the same time");
  w = await f.get();
  assert.equal(w.ownerRepairs![0]!.state, "sent");
  assert.equal(ownerStrips(w)[0]!.to, "Docs agent");
  assert.equal(messageStrip(w, clock)!.to, w.mainAgentTitle ?? "the main agent");
});

test("fixed on GitHub: done, and nobody else hears of it", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.tick();
  await f.show({ failedChecks: [], head: "fixed" });
  await f.tick(130_000);
  assert.equal((await f.get()).ownerRepairs![0]!.state, "done");
  await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [1, 0]);
  assert.equal(liteHistory(await f.get()).ownerRepairs!.length, 0, "lists carry only the open ones");
});

test("still open after its one try: the main agent gets it, and the agent never twice", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.tick();
  f.agents.set("docs-agent", { title: "Docs agent", busy: true });
  for (let i = 0; i < 5; i++) await f.tick(130_000);
  assert.equal((await f.get()).ownerRepairs![0]!.state, "sent", "its turn runs: it still has it");
  f.agents.set("docs-agent", { title: "Docs agent", busy: false });
  await f.tick(130_000);
  assert.equal((await f.get()).ownerRepairs![0]!.state, "returned");
  await f.tick(); await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [1, 1]);
  // Another push, another failure: new work, so its own agent's again once the main agent is off that PR.
  await f.edit(w => { for (const b of w.batches) { b.state = "completed"; b.settledAt = iso(clock); } });
  await f.show({ head: "next", failedChecks: ["types"] });
  await f.tick(); await f.tick();
  assert.equal(f.sent.length, 2);
});

test("a try is judged on a GitHub read from after it, not the one before its push", async t => {
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.tick();
  f.reading(false);
  await f.tick(130_000); await f.tick(130_000);
  assert.equal((await f.get()).ownerRepairs![0]!.state, "sent", "GitHub wasn't read since");
  await f.tick(OWNER_READ_MAX_MS);
  assert.equal((await f.get()).ownerRepairs![0]!.state, "returned", "but never forever");
});

test("no agent to take it: the main agent gets it at once, also when that happens later", async t => {
  for (const [name, a] of [["archived, gone or unused", null], ["unknown", new Error("unreachable")]] as const) {
    const f = await fixture(t, [lead()]);
    f.agents.set("docs-agent", a);
    await f.tick(); await f.tick();
    assert.deepEqual([f.sent.length, f.main.length], [0, 1], name);
  }
  const queued = await fixture(t, [lead()]);
  await queued.tick(); queued.agents.set("docs-agent", null); await queued.tick(); await queued.tick();
  assert.deepEqual([queued.sent.length, queued.main.length], [0, 1], "archived before it went");
  const sent = await fixture(t, [lead()]);
  await sent.tick(); await sent.tick();
  sent.agents.set("docs-agent", { title: null, busy: true }); await sent.tick(1000);
  sent.agents.set("docs-agent", new Error("unreachable")); await sent.tick(1000);
  assert.equal((await sent.get()).ownerRepairs![0]!.state, "sent", "unknown is not gone");
  sent.agents.set("docs-agent", null); await sent.tick(1000);
  assert.equal((await sent.get()).ownerRepairs![0]!.state, "returned", "archived: at once, no idle wait");
  await sent.tick(); await sent.tick();
  assert.deepEqual([sent.sent.length, sent.main.length], [1, 1], "archived with it");
});

test("a busy agent's repair waits for it, and the main agent isn't told meanwhile", async t => {
  const f = await fixture(t, [lead()]);
  f.agents.set("docs-agent", { title: null, busy: true });
  for (let i = 0; i < 6; i++) await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [0, 0]);
  f.agents.set("docs-agent", { title: null, busy: false });
  await f.tick();
  assert.equal(f.sent.length, 1);
});

test("only Auto-send's own sends move: off, held, backlog, set aside or sent by the developer stays with the main agent", async t => {
  const condition = tasksFor(lead(), clock)[0]!;
  for (const [name, patch] of Object.entries<Partial<Workspace>>({
    off: { enable_auto_sends: false }, held: { hold: "Paused by you" }, manual: { manualTasks: [condition.key] },
    backlog: { autoSendsBaseline: { at: iso(clock - 9e6), keys: [`${condition.key}:${condition.fingerprint}`] } },
  })) {
    const f = await fixture(t, [lead(patch)]);
    await f.tick(); await f.tick();
    assert.deepEqual([(await f.get()).ownerRepairs, f.sent.length], [undefined, 0], name);
  }
  // Auto-send goes off while its message waits: the main agent's, for the developer's Send.
  const f = await fixture(t, [lead()]);
  await f.tick(); await f.edit(w => { w.enable_auto_sends = false; }); await f.tick();
  const w = await f.get();
  assert.deepEqual([w.ownerRepairs, w.batches.filter(b => b.state === "pending").length, f.sent.length], [undefined, 1, 0]);
  // The main agent already has a message about this PR.
  const main = await fixture(t, [lead({ batches: [{ ...w.batches.at(-1)!, state: "sent", sentAt: iso(clock), activityAt: iso(clock + 1e9), tasks: [{ ...condition, fingerprint: "older" }] }] })]);
  await main.tick(1000);
  assert.equal((await main.get()).ownerRepairs, undefined);
});

test("a send that fails for good, or finds the agent gone, passes to the main agent", async t => {
  const f = await fixture(t, [lead()], undefined, () => { throw new ConversationGone("docs-agent", "Conversation not found"); });
  await f.tick(); await f.tick();
  assert.equal((await f.get()).ownerRepairs![0]!.state, "returned");
  await f.tick(); await f.tick();
  assert.deepEqual([f.sent.length, f.main.length], [0, 1]);
});

test("a message the queue sent a moment before the record says so isn't lost, and one that vanished is", async () => {
  const { OwnerRepairs } = await import("../server/owner-repairs");
  const o = new OwnerRepairs({ snapshot: async () => ({ version: 1, workspaces: [] }) as never, mutate: async () => {}, agent: async () => null, held: () => false, wording: () => ({}), now: () => clock });
  let state: string | null = "sent";
  o.attachQueue({ register: () => {}, get: () => state ? { state } : undefined } as never);
  assert.equal(o.onQueue("lead", "r"), true);
  state = null;
  assert.equal(o.onQueue("lead", "r"), false);
});

test("it counts like every Auto-send: turns at once", async t => {
  const other = (id: string, agent: string) => lead({ id, mainAgentId: `${id}-main`, obligations: [task({ id: `${id}-task`, workingAgentId: agent })], prs: [pr({ key: `example/${id}#1`, repo: `example/${id}`, number: 1, registeredAgentId: agent, snapshot: failing() })] });
  const f = await fixture(t, [other("one", "docs-agent"), other("two", "api-agent")], 1);
  await f.tick(); await f.tick(); await f.tick(1000);
  assert.deepEqual(f.sent.map(s => s.to), ["docs-agent"]);
  await f.edit(w => { w.ownerRepairs![0]!.state = "done"; }, "one");
  await f.tick();
  assert.deepEqual(f.sent.map(s => s.to), ["docs-agent", "api-agent"]);
});
