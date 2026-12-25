import { testStore, rm, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isWorkspaceRoot, type WorkspaceAgent } from "../server/workspace-agent";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { Engine } from "../server/engine";
import { Store } from "../server/store";
import { applyDiscovery } from "../server/discovery";
import type { State } from "../shared/model";

const agent = (id: string, workspaceId: string, parent?: string): Agent => ({ id, workspaceId, createdAt: "2026-01-01T00:00:00Z", status: "idle", activeTurn: null, labels: parent ? { "paseo.parent-agent-id": parent } : {}, lastUserMessageAt: null, pendingPermissions: [], provider: "fixture", cwd: "/fixture" });
test("a parent in another workspace is launch provenance; a parent in the same workspace is a child scope", async () => {
  const caller = agent("created", "new-workspace", "creator");
  const parent = agent("creator", "creator-workspace");
  assert.equal(await isWorkspaceRoot(caller, async () => parent), true);
  assert.equal(await isWorkspaceRoot(caller, async () => ({ ...parent, archivedAt: "earlier" })), true, "archiving the creator does not revoke an independent workspace");
  assert.equal(await isWorkspaceRoot(caller, async () => ({ ...parent, workspaceId: caller.workspaceId })), false);
  assert.equal(await isWorkspaceRoot({ ...caller, archivedAt: "now" }, async () => parent), false);
  assert.equal(await isWorkspaceRoot(agent("direct", "new-workspace"), async () => { throw new Error("No lookup expected"); }), true);
});
test("unknown, malformed and self parent references cannot grant root scope", async () => {
  const caller = agent("created", "new-workspace", "creator");
  for (const parent of [null, { id: "wrong", workspaceId: "other", labels: {} }, { id: "creator", labels: {} }] as (WorkspaceAgent | null)[]) assert.equal(await isWorkspaceRoot(caller, async () => parent), false);
  assert.equal(await isWorkspaceRoot(caller, async () => { throw new Error("Directory unavailable"); }), false);
  assert.equal(await isWorkspaceRoot(agent("self", "new-workspace", "self"), async () => caller), false);
});

test("only an explicit parent on another host establishes independent ownership", async t => {
  const home = await tempDir(t, "follow-remote-parent-");
  t.after(() => { delete process.env.PASEO_HOME; delete process.env.PASEO_SERVER_ID; });
  process.env.PASEO_HOME = home;
  const child = agent("created", "new-workspace", "creator");
  const labels = { ...child.labels, "paseo.parent-server-id": "srv_remote" };
  const remote = { ...child, labels };
  let lookups = 0;
  const missing = async () => { lookups++; return null; };
  assert.equal(await isWorkspaceRoot(remote, missing), false, "no local identity");
  await writeFile(join(home, "server-id"), "srv_local\n");
  assert.equal(await isWorkspaceRoot(remote, missing), true);
  assert.equal(lookups, 2, "each check looks for the parent here first: its server label can be out of date");
  assert.equal(await isWorkspaceRoot({ ...remote, background: true }, missing), false);
  assert.equal(await isWorkspaceRoot({ ...remote, archivedAt: "now" }, missing), false);
  assert.equal(await isWorkspaceRoot({ ...remote, workspaceId: null }, missing), false);
  assert.equal(await isWorkspaceRoot({ ...remote, id: "creator" }, missing), false);
  for (const id of ["srv_local", " srv_local ", " "]) {
    const local = { ...child, labels: { ...labels, "paseo.parent-server-id": id } };
    assert.equal(await isWorkspaceRoot(local, missing), false);
    assert.equal(await isWorkspaceRoot(local, async () => agent("creator", "new-workspace")), false);
    assert.equal(await isWorkspaceRoot(local, async () => agent("creator", "other-workspace")), true);
  }
});

test("a foreign server label never makes a local same-workspace subagent a root", async t => {
  process.env.PASEO_SERVER_ID = "srv_local";
  t.after(() => { delete process.env.PASEO_SERVER_ID; });
  // Paseo keeps the old server label when it re-imports an agent under a local parent, and every label is foreign once
  // the daemon's own id changes. The parent being here is what counts.
  const child = agent("helper", "new-workspace", "main");
  child.labels["paseo.parent-server-id"] = "srv_elsewhere";
  assert.equal(await isWorkspaceRoot(child, async () => agent("main", "new-workspace")), false);
  assert.equal(await isWorkspaceRoot(child, async () => ({ ...agent("main", "new-workspace"), archivedAt: "earlier" })), false);
  assert.equal(await isWorkspaceRoot(child, async () => agent("main", "other-workspace")), true, "launched from another local workspace");
  assert.equal(await isWorkspaceRoot(child, async () => { throw new Error("Daemon unavailable"); }), false, "a failed lookup is not an absent parent");
  assert.equal(await isWorkspaceRoot(child, async () => null), true, "Paseo answered: no such agent here");
});

async function fixture(t: any, enableDefault = true, parentIndexed = true) {
  const directory = await tempDir(t, "follow-created-agent-");
  let timelineCalls = 0;
  const parent = agent("creator", "creator-workspace"); let agents: Agent[] = parentIndexed ? [parent] : [];
  const created = agent("created", "new-workspace", parent.id);
  const client = {
    fetchAgents: async () => ({ entries: agents.map(agent => ({ agent })), pageInfo: { hasMore: false } }),
    fetchWorkspaces: async () => ({ entries: [{ id: "new-workspace", name: "Independent task", projectId: "project" }], pageInfo: { hasMore: false } }),
    listProjects: async () => ({ projects: [{ projectId: "project", projectKey: "remote:github.com/example/parcel-tracker", projectKind: "git" }] }),
    fetchAgent: async (id: string) => ({ agent: id === parent.id ? parent : agents.find(a => a.id === id) }),
    fetchAgentTimeline: async () => { timelineCalls++; return { entries: [], hasOlder: false, error: null, gap: false, staleCursor: false }; },
  } as unknown as Daemon;
  const gateway = new PaseoGateway((async work => work(client)) as typeof withDaemon);
  const store = testStore(Store, directory);
  const state: State = { version: 1, workspaces: [], projectDefaults: { project: enableDefault } };
  await store.mutate(s => Object.assign(s, state));
  return { gateway, store, state, created, parent, timelineCalls: () => timelineCalls, add: (...more: Agent[]) => { agents.push(...more); }, populate: () => { agents.push(created, agent("same-workspace-child", created.workspaceId!, created.id)); } };
}
test("workspace-first creation automatically tracks its later cross-workspace child as the local main", async t => {
  const f = await fixture(t);
  applyDiscovery(f.state, await f.gateway.discover(f.state), Date.now()); assert.equal(f.state.workspaces.length, 0, "an empty workspace does not invent an owner");
  f.populate();
  // Paseo announces each new agent; the directory reads its snapshot instead of re-listing everything.
  for (const id of ["created", "same-workspace-child"]) await f.gateway.directory.agentCreated({ id, workspaceId: "new-workspace", provider: "fixture", cwd: "/", title: null });
  applyDiscovery(f.state, await f.gateway.discover(f.state), Date.now());
  const w = f.state.workspaces[0]; assert.equal(w.id, "new-workspace"); assert.equal(w.mainAgentId, f.created.id); assert.equal(w.enable_tracking, true); assert.equal(w.enable_auto_sends, true);
  assert.deepEqual(w.contributorAgentIds, []); assert.equal(w.batches.length, 0);
});
test("Track succeeds for an independently launched workspace and fetches a creator missing from the live directory", async t => {
  const f = await fixture(t, false, false); f.populate();
  // Only activation/discovery are exercised: runtime and messaging are inert synthetic stubs.
  f.gateway.observe = async () => ({ busy: false, reason: null, archived: false });
  f.gateway.label = async () => {};
  const engine = new Engine(f.store, { observe: async () => new Map() }, f.gateway);
  const w = await engine.activate("new-workspace");
  await engine.stop(); // Drain activation’s background refresh before fixture directory cleanup.
  assert.equal(w.mainAgentId, f.created.id); assert.equal(w.enable_tracking, true); assert.equal(w.enable_auto_sends, true);
  assert.equal(w.batches.length, 0); assert.deepEqual(w.contributorAgentIds, []);
});


test("targeted startup and Track discovery skip transcript reads; background discovery retains them", async t => {
  const f = await fixture(t); f.populate();
  const rows = await f.gateway.discover(f.state, "new-workspace");
  assert.equal(rows[0].mainAgentId, f.created.id); assert.equal(f.timelineCalls(), 0);
  assert.equal(rows[0].history, undefined);
  await f.gateway.discover(f.state); assert.equal(f.timelineCalls(), 1);
});

test("discover a remote launch on first open and keep its local helpers out of tracking", async t => {
  process.env.PASEO_SERVER_ID = "srv_developer";
  t.after(() => { delete process.env.PASEO_SERVER_ID; });
  const f = await fixture(t, true, false);
  const labels = { "paseo.parent-agent-id": "remote-owner", "paseo.parent-server-id": "srv_coordinator" };
  f.created.labels = labels;
  const opening = { id: f.created.id, workspaceId: "new-workspace", cwd: "/fixture", provider: "fixture", labels };
  const rows = await f.gateway.discover(f.state, opening.workspaceId, undefined, opening);
  assert.deepEqual(rows.map(row => row.mainAgentId), [f.created.id]);
  f.populate();
  for (const id of [f.created.id, "same-workspace-child"]) {
    await f.gateway.directory.agentCreated({ id, workspaceId: opening.workspaceId, provider: opening.provider, cwd: opening.cwd, title: null });
  }
  applyDiscovery(f.state, await f.gateway.discover(f.state), Date.now());
  const [workspace] = f.state.workspaces;
  assert.equal(workspace.mainAgentId, f.created.id);
  assert.equal(workspace.enable_tracking, true);
  assert.deepEqual(workspace.contributorAgentIds, []);
  assert.deepEqual(f.created.labels, { "paseo.parent-agent-id": "remote-owner", "paseo.parent-server-id": "srv_coordinator" });
});

const remoteLaunch = (id: string, workspaceId: string, createdAt: string): Agent => ({ ...agent(id, workspaceId, "coordinator"), createdAt, lastUserMessageAt: createdAt, labels: { "paseo.parent-agent-id": "coordinator", "paseo.parent-server-id": "srv_coordinator" } });
async function occupied(t: any, mainStatus: Agent["status"]) {
  process.env.PASEO_SERVER_ID = "srv_developer";
  t.after(() => { delete process.env.PASEO_SERVER_ID; });
  const f = await fixture(t, true, false);
  const main = { ...agent("local-main", "new-workspace"), status: mainStatus };
  f.add(main);
  return { ...f, main, remote: remoteLaunch("remote-launch", "new-workspace", "2026-02-01T00:00:00Z") };
}
test("a remote launch into an occupied workspace joins as a contributor and never displaces the main agent", async t => {
  const f = await occupied(t, "closed");
  const start = Date.parse("2026-02-01T00:00:00Z");
  applyDiscovery(f.state, await f.gateway.discover(f.state), start);
  const [w] = f.state.workspaces;
  assert.equal(w.mainAgentId, "local-main");
  f.add(f.remote); await f.gateway.directory.agentCreated({ id: f.remote.id, workspaceId: w.id, provider: "fixture", cwd: "/", title: null });
  // Idle agents unload, so the main reads closed for hours. That hands over to another local root, never to a remote launch.
  w.mainClosedSince = new Date(start - 24 * 60 * 60_000).toISOString();
  const rows = await f.gateway.discover(f.state);
  assert.equal(rows[0].mainAgentId, "local-main"); assert.equal(rows[0].replacesMainAgentId, undefined);
  applyDiscovery(f.state, rows, start);
  assert.equal(w.mainAgentId, "local-main"); assert.deepEqual(w.contributorAgentIds, ["remote-launch"]);
  // Once the main is archived somebody has to own the workspace.
  f.main.archivedAt = "2026-02-02T00:00:00Z";
  await f.gateway.directory.agentCreated({ id: f.main.id, workspaceId: w.id, provider: "fixture", cwd: "/", title: null });
  assert.equal((await f.gateway.discover(f.state))[0].mainAgentId, "remote-launch");
});
test("a remote launch opening in a workspace not tracked yet leaves its first agent the main", async t => {
  const f = await occupied(t, "idle");
  const { id, workspaceId, cwd, provider, labels } = f.remote;
  const rows = await f.gateway.discover(f.state, workspaceId!, undefined, { id, workspaceId: workspaceId!, cwd: cwd!, provider: provider!, labels });
  assert.equal(rows[0].mainAgentId, "local-main"); assert.deepEqual(rows[0].contributorAgentIds, ["remote-launch"]);
});
test("a failed parent lookup records no owner and takes no recorded one away", async t => {
  const f = await occupied(t, "closed");
  const live = f.gateway.directory.live.bind(f.gateway.directory);
  let down = true;
  f.gateway.directory.live = async (client, id) => { if (down && id === "coordinator") throw new Error("Daemon unavailable"); return live(client, id); };
  f.main.archivedAt = "2026-01-02T00:00:00Z";
  f.add(f.remote);
  assert.deepEqual(await f.gateway.discover(f.state), [], "no answer is not a remote parent");
  await assert.rejects(f.gateway.parentAgent("coordinator"));
  down = false;
  await f.gateway.directory.read({ fresh: true });
  applyDiscovery(f.state, await f.gateway.discover(f.state), Date.now());
  assert.equal(f.state.workspaces[0].mainAgentId, "remote-launch");
  assert.equal(await f.gateway.parentAgent("coordinator"), null, "Paseo answered: not here");
  down = true;
  f.add({ ...agent("second-chat", "new-workspace"), createdAt: "2026-03-01T00:00:00Z" });
  await f.gateway.directory.read({ fresh: true });
  const [row] = await f.gateway.discover(f.state);
  assert.equal(row.mainAgentId, "remote-launch"); assert.deepEqual(row.contributorAgentIds, ["second-chat"]);
});
test("the owner chain asks Paseo for a parent the directory doesn't list", async () => {
  const source = await readFile("index.server.ts", "utf8");
  const chain = source.slice(source.indexOf("const cachedChain ="), source.indexOf("return ownerChain(agentId, lookup);"));
  assert.match(chain, /isWorkspaceRoot\(.*gateway\.parentAgent\(id\)\)/);
});
