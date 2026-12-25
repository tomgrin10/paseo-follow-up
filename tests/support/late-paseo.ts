import { mock, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Governor } from "../../server/governor";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./hanging-host";

/**
 * a-missed-open-is-followed-later. Paseo loads its plugins before it listens, so a worker can run first. 2026-12-24: a
 * start-up read's refused connection then held every daemon call for 14 s, and the workspaces opened meanwhile weren't
 * followed. The real worker runs here on a test clock, on a busy machine (the governor holds the engine's tick, which
 * would find them otherwise); its daemon client is a stand-in that refuses until Paseo listens, `lateMs` after the
 * worker starts. A process has one worker's connection, so each delay is a test file of its own.
 */
type Before = (input: { request: Record<string, unknown> }, context: { paseo: unknown }) => Promise<Record<string, unknown>>;
const turn = setImmediate;
/** Real work under way that can end without the clock moving: a file call, a program Follow-up started. */
const working = () => process.getActiveResourcesInfo().some(r => r.startsWith("FSReq") || r === "ProcessWrap");
/** Between two file calls of one job there are a few turns with neither: it has settled after this many in a row. */
const QUIET_TURNS = 40;
async function settled(): Promise<void> {
  const from = performance.now();
  for (let quiet = 0; quiet < QUIET_TURNS; quiet++) {
    await new Promise(r => turn(r));
    if (working()) { quiet = -1; assert.ok(performance.now() - from < 30_000, `still working after 30 s: ${process.getActiveResourcesInfo().join(", ")}`); }
  }
}

export async function workerStartsBeforePaseo(t: TestContext, lateMs: number): Promise<void> {
  const host = await hangingHost(); t.after(() => host.close());
  // Only Paseo is away here: the outside CLIs fail at once instead of holding start-up for their real time limits.
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const page = { hasMore: false, nextCursor: null }; let listening = false; let gone: string[] = [], unlisted: string[] = [];
  const asked = new Set<string>(); let lists = 0; const listed: string[] = [];
  const agent = (id: string) => ({ id: `agent-${id}`, workspaceId: `ws-${id}`, provider: "claude", labels: {}, status: "closed", createdAt: "2026-01-05T00:00:00Z", archivedAt: null, lastUserMessageAt: null, pendingPermissions: [], cwd: host.root });
  const paseo: Record<string, unknown> = {
    connectionState: { status: "connected" },
    async connect() { if (!listening) throw new Error("connect ECONNREFUSED"); },
    async close() {},
    getLastServerInfoMessage: () => ({ version: "0.22.4", features: {} }),
    fetchWorkspaces: async () => { lists++; return { entries: listed.filter(id => !unlisted.includes(id)).map(id => ({ id: `ws-${id}`, name: `Work ${id}`, projectId: "project-1", ...(gone.includes(id) ? { archivingAt: "2026-01-05T00:00:00Z" } : {}) })), pageInfo: page }; },
    fetchAgents: async () => ({ entries: listed.map(id => ({ agent: agent(id) })), pageInfo: page }),
    listProjects: async () => ({ projects: [{ projectId: "project-1", projectKey: "acme", projectDisplayName: "Acme", projectRootPath: host.root, projectKind: "directory" }] }),
  };
  // Every other call is a refusal that is remembered: following must not need one.
  class DaemonClient { constructor() { return new Proxy(paseo, { get: (of, key) => key === "then" || typeof key === "symbol" ? undefined : key in of ? of[key] : (...args: unknown[]) => { asked.add(`${key}(${JSON.stringify(args).slice(0, 80)})`); return Promise.reject(new Error(`no ${key} here`)); } }) as never; } }
  const g = globalThis as { require?: NodeJS.Require }; const load = g.require!;
  g.require = Object.assign((id: string) => id === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : load(id), load);
  t.after(() => { g.require = load; });
  t.mock.method(Governor.prototype, "allowsBackground", () => false);

  // Before the import: the worker's connection keeps the clock it finds then.
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() }); t.after(() => mock.timers.reset());
  const { default: contribute } = await import("../../index.server");
  // Files are read and programs run in real time, so the clock stands still until what is due has finished.
  const pass = async (ms: number, done?: () => Promise<boolean>) => { for (let at = 0; at < ms; at += 250) { if (await done?.()) return at; mock.timers.tick(250); await settled(); } return ms; };
  const { server, handlers } = fakeServer(); const befores = new Map<string, Before>();
  (server as { before: unknown }).before = (name: string, handler: Before) => { befores.set(name, handler); return () => undefined; };
  const stop = contribute(server as never) as unknown as () => Promise<void>;
  t.after(async () => { mock.timers.reset(); await stop(); });
  const call = async (name: string, input: unknown) => { const rpc = handlers.get(name) as Registered; return rpc.run(await rpc.input.parseAsync(input), { paseo: {} }); };
  const main = async (id: string) => { const w = (await call("follow.get", { workspaceId: `ws-${id}` }) as { workspace?: { mainAgentId?: string; enable_tracking?: boolean } | null }).workspace; return w?.enable_tracking ? w.mainAgentId : undefined; };
  const open = (id: string) => { listed.push(id); return befores.get("agent.session_open")!({ request: { agentId: `agent-${id}`, workspaceId: `ws-${id}`, provider: "claude", purpose: "interactive", cwd: host.root, title: `Work ${id}`, labels: {}, env: {}, tools: [], mcpServers: {} } }, { paseo: { agents: { ref: () => ({ refresh: async () => ({ agent: agent(id) }) }) } } }); };

  await call("follow.set-follow-settings", { enable_follow_every: false }); await open("off");
  await call("follow.set-follow-settings", { enable_follow_every: true });
  await open("before"); await open("archived"); gone = ["archived"]; await open("unlisted"); unlisted = ["unlisted"];
  await pass(lateMs); assert.equal(await main("before"), undefined, "Paseo can't say yet whether it is followed");
  listening = true; await open("after");
  const took = await pass(16_000, async () => !!await main("before") && !!await main("after"));
  assert.equal(await main("before"), "agent-before", "opened before Paseo listened"); assert.equal(await main("after"), "agent-after", "opened right after");
  assert.ok(took < 15_000, `followed ${took} ms after Paseo listens`);
  assert.ok(lists <= 4, `one list read answers for every listed workspace, the others look for the unlisted one: ${lists}`);
  assert.equal(await main("unlisted"), undefined, "Paseo doesn't list it yet"); unlisted = [];
  await pass(16_000, async () => !!await main("unlisted")); assert.equal(await main("unlisted"), "agent-unlisted", "listed only on a later read");
  await pass(5_000);
  assert.equal(await main("off"), undefined, "following was off when it opened"); assert.equal(await main("archived"), undefined, "archived meanwhile");
  assert.deepEqual([...asked].filter(c => /send|prompt|timeline|refresh|resume|create/i.test(c)), [], "no agent is written to, loaded or read");
}
