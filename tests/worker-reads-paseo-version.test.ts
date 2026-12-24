import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { until } from "./support/until";

/**
 * The worker reads Paseo's version only from a connection it already has, never by opening one: Paseo starts its plugins
 * before it answers, so a question at load would fail and hold up what comes after it (2026-12-24). The real worker runs
 * here; its daemon client is a stand-in, refused when asked for during the load.
 */
type Before = (input: { request: Record<string, unknown> }, context: { paseo: unknown }) => Promise<Record<string, unknown>>;

test("the worker opens no connection for Paseo's version while it loads, and marks it once it has one", { timeout: 60_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  // Only Paseo matters here: the outside CLIs fail at once instead of holding start-up for their time limits.
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const page = { hasMore: false, nextCursor: null }; const workspace = { id: "ws-new", name: "New work", projectId: "project-1" };
  let loading = true, dropped = false; let early = 0, made = 0, asked = 0; let heartbeat = () => {}; let version: string | undefined;
  class DaemonClient {
    constructor() { made++; }
    get connectionState() { return { status: dropped ? "disconnected" : "connected" }; }
    async connect() {}
    async close() {}
    getLastServerInfoMessage() { asked++; return { version, features: {} }; }
    async fetchWorkspaces() { if (dropped) throw new Error("socket dropped"); return { entries: [workspace], pageInfo: page }; }
    async fetchAgents() { return { entries: [], pageInfo: page }; }
    async listProjects() { return { projects: [{ projectId: "project-1", projectKey: "acme", projectDisplayName: "Acme", projectRootPath: host.root, projectKind: "directory" }] }; }
  }
  class NotListening extends DaemonClient { async connect() { early++; throw new Error("connect ECONNREFUSED"); } }
  const g = globalThis as { require?: NodeJS.Require }; const load = g.require!;
  g.require = Object.assign((id: string) => id === "@getpaseo/client/internal/daemon-client" ? { DaemonClient: loading ? NotListening : DaemonClient } : load(id), load);
  t.after(() => { g.require = load; });
  // The hooks' heartbeat, run by hand.
  const setInterval = globalThis.setInterval;
  globalThis.setInterval = ((run: () => void, ms?: number, ...rest: unknown[]) => { if (ms === 30_000 && String(run).includes("agentHooks.heartbeat")) heartbeat = run; return setInterval(run, ms, ...rest as []); }) as typeof setInterval;
  t.after(() => { globalThis.setInterval = setInterval; });

  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(); const befores = new Map<string, Before>();
  (server as { before: unknown }).before = (name: string, handler: Before) => { befores.set(name, handler); return () => undefined; };
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  loading = false;
  const get = handlers.get("follow.get") as Registered;
  const followed = async () => (await get.run(await get.input.parseAsync({ workspaceId: workspace.id }), { paseo: {} }) as { workspace?: { mainAgentId?: string } | null }).workspace;
  await followed(); // any RPC waits for start-up

  const open = (agentId: string, workspaceId: string) => befores.get("agent.session_open")!({ request: { agentId, workspaceId, provider: "claude", purpose: "interactive", cwd: host.root, title: "New work", labels: {}, env: {}, tools: [], mcpServers: {} } }, { paseo: { agents: { ref: () => ({ refresh: async () => ({ agent: { id: agentId, workspaceId, provider: "claude", labels: {} } }) }) } } });
  await open("agent-new", workspace.id);
  assert.equal((await followed())?.mainAgentId, "agent-new", "followed from its first session");
  assert.equal(early, 0, "nothing connects to Paseo while the worker loads");

  // The version comes from the connection the worker has: unknown at first here, then read with the heartbeat.
  const mark = async () => JSON.parse(await readFile(join(host.directory, "tools-instance.json"), "utf8")) as { reattaches?: boolean };
  assert.equal((await mark()).reattaches, undefined);
  // With no connection the heartbeat asks nothing: it waits for one that something else opens.
  const { MissedOpens } = await import("../server/missed-opens");
  t.mock.method(MissedOpens.prototype, "add", () => {});
  dropped = true; await open("agent-other", "ws-other"); const before = made;
  heartbeat(); for (let i = 0; i < 50; i++) await new Promise(r => setImmediate(r));
  assert.equal(made, before, "the version question opened a connection");
  dropped = false; const askedBefore = asked; await open("agent-other", "ws-other"); assert.equal(made, before + 1);
  await until(() => asked > askedBefore, "the question on the new connection, before any heartbeat");
  assert.equal((await mark()).reattaches, undefined);
  version = "0.22.4"; heartbeat();
  await until(async () => (await mark()).reattaches === true, "the mark");
});
