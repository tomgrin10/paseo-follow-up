import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { applyDiscovery, setMainAgent } from "../server/discovery";
import { agentWorkspace, Engine } from "../server/engine";
import { Store } from "../server/store";
import { DIRTY_REFRESH_MS } from "../server/directory";
import { HistoryCache } from "../server/history-cache";
import { SessionGuard } from "../server/session-guard";
import type { State } from "../shared/model";
import { clock, workspace } from "./fixtures";
import { tempDir, testStore } from "./support/store-temp-dir";
import { queueEngine } from "./support/queue";

/**
 * Invariant 1380, an-older-list-never-drops-a-contributor. 2026-12-24: a helper detached from its parent, then reopened, became a contributor at its session's open. A scan with
 * an agent list from before the detach took it off again, so its Follow-up calls were refused until the next list.
 */
const iso = (ms: number) => new Date(ms).toISOString();
const PARENT = "paseo.parent-agent-id";
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await tempDir(t, "follow-older-list-"); let now = clock;
  const agent = (id: string, labels: Record<string, string>): Agent => ({ id, workspaceId: "ws-lamp", provider: "codex", cwd: "/fixture", createdAt: iso(clock), status: "closed", activeTurn: null, labels, lastUserMessageAt: iso(clock), pendingPermissions: [] } as unknown as Agent);
  const agents = [agent("a-main", {}), agent("a-helper", { [PARENT]: "a-main" })];
  let hold: Promise<void> | null = null; let asked = () => {};
  const client = {
    fetchAgents: async () => { const entries = agents.map(a => ({ agent: structuredClone(a) })); asked(); await hold; return { entries, pageInfo: { hasMore: false, nextCursor: null } }; },
    fetchWorkspaces: async () => ({ entries: [{ id: "ws-lamp", name: "Lamp catalog", projectId: "project" }], pageInfo: { hasMore: false, nextCursor: null } }),
    listProjects: async () => ({ projects: [] }),
    fetchAgent: async (id: string) => { const a = agents.find(x => x.id === id); return a ? { agent: structuredClone(a) } : null; },
  } as unknown as Daemon;
  const worker = () => new PaseoGateway((async work => work(client)) as typeof withDaemon, new SessionGuard(dir), async () => false, new HistoryCache(null), () => now);
  const gateway = worker();
  const state = { version: 1, workspaces: [workspace({ id: "ws-lamp", mainAgentId: "a-main", contributorAgentIds: [], enable_tracking: true })] } as unknown as State;
  return {
    gateway, worker, dir, agents, client, now: () => now, state, advance: (ms: number) => { now += ms; },
    /** What Paseo's detach does. */
    detach: () => { delete agents[1]!.labels[PARENT]; },
    /** What session_open records for a root agent that isn't main (index.server.ts; its own test below). */
    open: (w = state.workspaces[0]!) => { w.contributorAgentIds = [...new Set([...(w.contributorAgentIds ?? []), "a-helper"])]; gateway.directory.contributorJoined("a-helper", w.id); },
    contributors: (i = 0) => state.workspaces[i]!.contributorAgentIds,
    scan: async () => applyDiscovery(state, await gateway.discover(state), now),
    mayWrite: () => { try { agentWorkspace(state, "a-helper", "write", "ws-lamp", "pr"); return true; } catch (e) { return (e as Error).message.slice(0, 60); } },
    holdLists: () => { let release!: () => void; hold = new Promise(r => { release = r; }); const listing = new Promise<void>(r => { asked = r; }); return { listing, release: () => { hold = null; release(); } }; },
  };
}

const turnEnded = (f: { gateway: PaseoGateway }) => f.gateway.directory.turnEnded({ id: "a-helper", workspaceId: "ws-lamp", provider: "codex", cwd: "/fixture", title: null }, { kind: "completed" });

test("a list asked for before the agent joined, applied after it, keeps the agent", async t => {
  const f = await fixture(t); const held = f.holdLists();
  const scan = f.scan(); await held.listing;
  f.detach(); f.open(); assert.equal(f.mayWrite(), true);
  held.release(); await scan;
  assert.equal(f.mayWrite(), true);
});

test("so does a scan that starts after it on the list the directory remembers, whatever patched its rows since", async t => {
  const f = await fixture(t); await f.scan();
  f.advance(5_000); f.detach(); f.open(); assert.equal(f.mayWrite(), true);
  f.advance(15_000); turnEnded(f); await f.gateway.directory.live(f.client, "a-main");
  await f.scan(); const during = f.mayWrite();
  f.advance(DIRTY_REFRESH_MS); await f.scan();
  assert.deepEqual([during, f.mayWrite()], [true, true], "[on the remembered list, on the next one]");
  assert.equal(f.gateway.directory.joinsPending(), false, "the next list decided, so the join is forgotten");
});

test("a list asked for after the join decides: an agent it shows as a child goes, and an older scan still under way can't undo it", async t => {
  const f = await fixture(t);
  const older = await f.gateway.discover(f.state); f.open();
  f.advance(DIRTY_REFRESH_MS); turnEnded(f); await f.scan();
  assert.deepEqual(f.contributors(), []);
  // The other way round: the newer list has the agent, then the older scan is applied.
  f.detach(); f.open(); f.advance(DIRTY_REFRESH_MS); turnEnded(f); await f.scan();
  assert.deepEqual([f.contributors(), f.gateway.directory.joinsPending()], [["a-helper"], false]);
  applyDiscovery(f.state, older, f.now());
  assert.deepEqual(f.contributors(), ["a-helper"]);
});

test("an older list never brings back an agent something else took off after it joined", async t => {
  const main = await fixture(t); await main.scan(); main.detach(); main.open();
  const older = await main.gateway.discover(main.state);
  setMainAgent(main.state.workspaces[0]!, "a-helper", "claim", main.now());
  applyDiscovery(main.state, older, main.now());
  assert.deepEqual([main.state.workspaces[0]!.mainAgentId, main.contributors()], ["a-helper", ["a-main"]], "it became the main agent");

  const taken = await fixture(t); await taken.scan(); taken.detach(); taken.open();
  taken.state.workspaces[0]!.contributorAgentIds = []; await taken.scan();
  assert.deepEqual(taken.contributors(), [], "it was taken off");

  const archived = await fixture(t); await archived.scan(); archived.detach(); archived.open();
  archived.gateway.directory.agentArchived("a-helper", iso(clock)); await archived.scan();
  assert.deepEqual([archived.contributors(), archived.gateway.directory.joinsPending()], [[], false], "it was archived");

  const moved = await fixture(t); await moved.scan(); moved.detach(); moved.open();
  moved.state.workspaces.push(workspace({ id: "ws-kiln", mainAgentId: "a-kiln", contributorAgentIds: [], enable_tracking: true })); moved.open(moved.state.workspaces[1]!);
  await moved.scan();
  assert.deepEqual([moved.contributors(0), moved.contributors(1)], [[], ["a-helper"]], "it moved to another workspace");
});

test("an agent Paseo no longer has is forgotten, and after a worker restart the first list decides, as before", async t => {
  const f = await fixture(t); await f.scan(); f.open(); f.agents.pop();
  await f.gateway.directory.live(f.client, "a-helper"); assert.equal(f.gateway.directory.joinsPending(), false);
  const again = await fixture(t); again.open(); const restarted = again.worker();
  applyDiscovery(again.state, await restarted.discover(again.state), again.now());
  assert.deepEqual(again.contributors(), []);
});

test("through the engine and its saved state: kept on the older list, settled by the next", async t => {
  const f = await fixture(t); const store = testStore(Store, f.dir);
  await store.mutate(s => { s.workspaces = structuredClone(f.state.workspaces); });
  const engine = new Engine(store, { viewer: async () => "example" } as never, f.gateway, f.now); await queueEngine(engine, f.gateway, f.dir); t.after(() => engine.stop());
  const saved = async () => (await store.snapshot()).workspaces[0]!.contributorAgentIds;
  await engine.tick();
  await store.mutate(s => f.open(s.workspaces[0]!)); f.advance(15_000); await engine.tick();
  assert.deepEqual(await saved(), ["a-helper"]);
  f.advance(DIRTY_REFRESH_MS); turnEnded(f); await engine.tick();
  assert.deepEqual(await saved(), [], "Paseo still lists it as a child");
});

test("session open says when it makes an agent a contributor", async () => {
  const source = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  const added = source.split("\n").filter(l => /contributorAgentIds = \[\.\.\.new Set\(.*request\.agentId/.test(l));
  assert.equal(added.length, 1); assert.match(added[0]!, /gateway\.directory\.contributorJoined\(request\.agentId, workspace\.id\)/);
});
