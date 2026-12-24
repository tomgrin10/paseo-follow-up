import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { PaseoGateway, workerClientOptions, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { applyDiscovery } from "../server/discovery";
import { Engine } from "../server/engine";
import { Store } from "../server/store";
import { isWorkspaceRoot } from "../server/workspace-agent";
import { wholePaseo, wholeServer } from "../server/whole-paseo";
import { followsByDefault, NO_PROJECT_ID } from "../shared/settings";
import { NO_PROJECT, projectLabel } from "../shared/project-label";
import { clock } from "./fixtures";
import type { State } from "../shared/model";

// Invariant a-workspace-needs-no-project. 2026-12-21: a workspace Paseo 0.22 made with no project never appeared in
// Follow-up; every root tool in it said it couldn't locate the caller's workspace, and track found no main agent.
// Paseo leaves such workspaces and their agents out for a client that doesn't declare it can show them.

const page = <T>(entries: T[]) => ({ entries, pageInfo: { hasMore: false, nextCursor: null } });
const agent = (id: string, workspaceId: string): Agent => ({ id, workspaceId, provider: "fixture", cwd: "/fixture", title: id, createdAt: "2026-02-01T00:00:00Z", status: "idle", archivedAt: null, labels: {}, lastUserMessageAt: null, pendingPermissions: [] });
/** Paseo 0.22's answers: with the capability, everything; without it, no projectless workspace and none of its agents. */
function paseo(declares: boolean, feature = true) {
  const workspaces = [{ id: "ws-app", name: "App", projectId: "project" as string | null }, { id: "ws-notes", name: "Launch notes", projectId: null }];
  const agents = [agent("app-main", "ws-app"), agent("notes-main", "ws-notes")];
  const requests = { fetchAgent: 0, listProjects: 0 };
  const seen = (id?: string | null) => declares || workspaces.find(w => w.id === id)?.projectId !== null;
  const client = {
    getLastServerInfoMessage: () => ({ features: feature ? { projectlessWorkspaces: true } : {} }),
    fetchAgents: async () => page(agents.filter(a => seen(a.workspaceId)).map(a => ({ agent: a }))),
    fetchWorkspaces: async () => page(workspaces.filter(w => seen(w.id))),
    findWorkspace: async (id: string) => workspaces.find(w => w.id === id && seen(w.id)) ?? null,
    listProjects: async () => { requests.listProjects++; return { projects: [{ projectId: "project", projectKey: "host:local/app", projectKind: "directory", projectDisplayName: "app", projectRootPath: "/work/app" }] }; },
    fetchAgent: async (id: string) => { requests.fetchAgent++; const a = agents.find(x => x.id === id && seen(x.workspaceId)); return a ? { agent: a } : null; },
    fetchAgentTimeline: async () => ({ entries: [], startCursor: null, hasOlder: false, error: null, gap: false, staleCursor: false }),
  } as unknown as Daemon;
  const api = {
    agents: { ref: (id: string) => ({ id, refresh: () => client.fetchAgent(id), send: async () => "sent" }), list: async (o?: unknown) => client.fetchAgents(o) },
    workspaces: { ref: (id: string) => ({ id, refresh: async () => workspaces.find(w => w.id === id && seen(w.id)) ?? null }), archive: async (id: string) => `archived ${id}` },
  };
  return { client, api, requests, connect: (async work => work(client)) as typeof withDaemon };
}
const empty = (over: Partial<State> = {}): State => ({ version: 1, workspaces: [], ...over });

test("the worker's client says it can show workspaces with no project", async t => {
  const before = process.env.PASEO_DAEMON_URL; process.env.PASEO_DAEMON_URL = "ws://127.0.0.1:1/ws";
  t.after(() => { if (before === undefined) delete process.env.PASEO_DAEMON_URL; else process.env.PASEO_DAEMON_URL = before; });
  assert.deepEqual((await workerClientOptions(null)).capabilities, { projectless_workspaces: true });
});

test("a workspace with no project is followed by default, and track, enroll's record and its main agent follow", async t => {
  const directory = await tempDir(t, "follow-projectless-");
  const p = paseo(true); const gateway = new PaseoGateway(p.connect);
  const store = testStore(Store, directory);
  const rows = await gateway.discover(await store.snapshot());
  assert.deepEqual(rows.map(r => [r.id, r.mainAgentId, r.enable_default_tracking]), [["ws-app", "app-main", true], ["ws-notes", "notes-main", true]]);
  await store.mutate(s => applyDiscovery(s, rows.filter(r => followsByDefault(s, r)), clock));
  assert.ok((await store.snapshot()).workspaces.find(w => w.id === "ws-notes")?.enable_tracking);
  assert.equal((await gateway.projectForWorkspace(empty(), "ws-notes"))?.enable_default_tracking, true, "session open asks this before it follows");
  // Track, after an opt-out.
  await store.mutate(s => { s.workspaceOptOuts = ["ws-notes"]; s.workspaces.find(w => w.id === "ws-notes")!.enable_tracking = false; });
  const w = await new Engine(store, { observe: async () => new Map() }, gateway, () => clock).activate("ws-notes");
  assert.equal(w.mainAgentId, "notes-main"); assert.equal(w.enable_tracking, true);
});

test("following never waits on the project list: a workspace whose project isn't listed is followed too", async () => {
  const p = paseo(true);
  (p.client as { listProjects: unknown }).listProjects = async () => { throw new Error("project list unavailable"); };
  assert.deepEqual((await new PaseoGateway(p.connect).discover(empty())).map(r => r.enable_default_tracking), [true, true]);
});

test("the No project switch and Follow every workspace decide for them, like a project's", async () => {
  const ids = async (over: Partial<State>) => (await new PaseoGateway(paseo(true).connect).discover(empty(over))).map(r => r.id);
  assert.deepEqual(await ids({ projectDefaults: { [NO_PROJECT_ID]: false } }), ["ws-app"]);
  assert.deepEqual(await ids({ enable_follow_every: false }), []);
  assert.deepEqual(await ids({ enable_follow_every: false, projectDefaults: { [NO_PROJECT_ID]: true } }), ["ws-notes"]);
  const p = paseo(true), gateway = new PaseoGateway(p.connect);
  assert.deepEqual((await gateway.projects(empty())).map(x => x.name), ["app", NO_PROJECT], "Settings lists them last");
  assert.deepEqual((await new PaseoGateway(paseo(false).connect).projects(empty())).map(x => x.name), ["app"], "no row while there are none");
});

test("a new workspace with no project never makes the project list stale", async () => {
  const p = paseo(true), gateway = new PaseoGateway(p.connect);
  await gateway.directory.read();
  gateway.directory.workspaceCreated({ id: "ws-new", projectId: null, name: "Pricing questions" });
  await gateway.directory.read();
  assert.equal(p.requests.listProjects, 1);
});

test("the plugin API's none is asked again on the worker's connection", async () => {
  const plugin = paseo(false), worker = paseo(true);
  const api = wholePaseo(plugin.api, worker.connect);
  assert.equal(await plugin.api.agents.ref("notes-main").refresh(), null, "Paseo's plugin connection doesn't see it");
  assert.equal((await api.agents.ref("notes-main").refresh())?.agent.workspaceId, "ws-notes");
  assert.equal((await api.workspaces.ref("ws-notes").refresh())?.name, "Launch notes");
  assert.equal(await api.agents.ref("nobody").refresh(), null, "an agent Paseo doesn't have stays none");
  assert.equal(await api.agents.ref("notes-main").send(), "sent"); assert.equal(await api.workspaces.archive("ws-notes"), "archived ws-notes");
  assert.equal(wholePaseo(api), api, "wrapped once"); assert.equal(wholePaseo(plugin.api), api);
  const asked = worker.requests.fetchAgent; await api.agents.ref("app-main").refresh();
  assert.equal(worker.requests.fetchAgent, asked, "an agent the plugin API has costs no second read");
});

// 2026-12-23, a live agent run: "Projectless workspaces require a newer client", from the plugin API's own connection.
test("a workspace without a project is created, and gets its agent, on the worker's connection", async () => {
  const plugin = { workspaces: { ref: (id: string) => ({ id, refresh: async () => null }), create: async (o: { source: { kind: string } }) => {
    if (o.source.kind === "managed_directory") throw new Error("Projectless workspaces require a newer client");
    return { id: "ws-plugin" };
  } } };
  const calls: unknown[] = [];
  const over = () => ({ workspaces: { create: async (o: unknown) => { calls.push(o); return { id: "ws-free" }; }, ref: (id: string) => ({ agents: { create: async (o: unknown) => { calls.push([id, o]); return { id: "a-1" }; } } }) } });
  const connect = (async (work: (client: never) => Promise<unknown>) => work({} as never)) as typeof withDaemon;
  const api = wholePaseo(plugin, connect, over);
  const made = await api.workspaces.create({ source: { kind: "managed_directory" } }) as unknown as { id: string; agents: { create(o: unknown): Promise<{ id: string }> } };
  assert.equal(made.id, "ws-free");
  assert.equal((await made.agents.create({ prompt: "hi" })).id, "a-1");
  assert.deepEqual(calls, [{ source: { kind: "managed_directory" } }, ["ws-free", { prompt: "hi" }]]);
  assert.equal((await api.workspaces.create({ source: { kind: "directory" } })).id, "ws-plugin", "every other one stays on the plugin API");
});

test("a Paseo without the feature is never asked twice, and a failed second look is no answer, never none", async () => {
  const old = paseo(false, false);
  assert.equal(await wholePaseo(paseo(false).api, old.connect).agents.ref("notes-main").refresh(), null); assert.equal(old.requests.fetchAgent, 0);
  const down = (async () => { throw new Error("Paseo is down"); }) as typeof withDaemon;
  const api = wholePaseo(paseo(false).api, down);
  await assert.rejects(api.agents.ref("notes-main").refresh(), /didn't answer for notes-main/);
  assert.equal((await api.agents.ref("app-main").refresh())?.agent.id, "app-main", "an agent the plugin API has needs no second look");
  // A parent nobody answered for grants nothing, whatever host its label names.
  const child = { id: "child", workspaceId: "ws-app", labels: { "paseo.parent-agent-id": "notes-main", "paseo.parent-server-id": "srv-elsewhere" } };
  assert.equal(await isWorkspaceRoot(child, async id => (await api.agents.ref(id).refresh())?.agent as never), false);
});

test("every handler the worker registers gets the whole API", async () => {
  const plugin = paseo(false), worker = paseo(true); const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  const register = (name: string, run: (input: unknown, context: unknown) => unknown) => { handlers.set(name, run); return () => handlers.delete(name); };
  const host = { on: register, before: register, handle: register, settings: "kept" };
  const server = wholeServer(host, worker.connect);
  const locate = async (_: unknown, context: unknown) => (await (context as { paseo: typeof plugin.api }).paseo.agents.ref("notes-main").refresh())?.agent.workspaceId;
  server.on("event", locate); server.before("open", locate); const off = server.handle("rpc", locate);
  for (const name of ["event", "open", "rpc"]) assert.equal(await handlers.get(name)!({}, { paseo: plugin.api, signal: null }), "ws-notes", name);
  assert.equal(server.settings, "kept"); off(); assert.equal(handlers.has("rpc"), false);
});

test("its project reads No project; an unread one stays unknown", () => {
  assert.equal(projectLabel({ projectId: null, projectDisplayName: null }), NO_PROJECT);
  assert.equal(projectLabel({ projectId: "p", projectDisplayName: "app", projectCustomName: "Storefront" }), "Storefront");
  assert.equal(projectLabel({}), null);
});
