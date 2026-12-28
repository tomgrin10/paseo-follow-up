// a-setting-that-starts-something-takes-a-press: the real worker (index.server.ts), its own wiring of the gate, the chat it
// reads, the card and the press. Over a stand-in Paseo. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OVERSEER_LABEL } from "../shared/overseer";
import type { Question } from "../shared/questions";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { until } from "./support/until";

type Handler = (event: object, context: object) => Promise<void>;
type Reply = { planId?: string; ran?: boolean; card?: string; changed?: { at: string; before: unknown; after: unknown }[] };

test("the worker: asked for is done with the old value in the reply, what starts something waits for the press", { timeout: 120_000 }, async t => {
  // First: the worker's folder is read as its files load, and the fixture's are the worker's own.
  const host = await hangingHost();
  const { heldFixture } = await import("./support/held-plans");
  const f = await heldFixture(t), me = f.parts.assistant;
  await f.parts.store.flush();
  for (const file of ["state.json", "overseer.json"]) await copyFile(join(f.root, file), join(host.directory, file));
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");

  const page = { hasMore: false, nextCursor: null }, chat: { seqStart: number; seqEnd: number; item: object }[] = [], sent: string[] = [];
  const say = (item: object) => { const seq = chat.length + 1; chat.push({ seqStart: seq, seqEnd: seq, item }); };
  const agent = { id: me, workspaceId: "wa", provider: "claude", cwd: host.root, title: "Assistant", labels: { [OVERSEER_LABEL]: "1" }, status: "idle", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), archivedAt: null, pendingPermissions: [] };
  const daemon: Record<string, unknown> = {
    connectionState: { status: "connected" }, async connect() {}, async close() {}, getLastServerInfoMessage: () => ({ version: "0.22.4", features: {} }),
    fetchWorkspaces: async () => ({ entries: [{ id: "wa", name: "Assistant", projectId: "p" }], pageInfo: page }), fetchAgents: async () => ({ entries: [{ agent }], pageInfo: page }),
    fetchAgent: async (agentId: string) => agentId === me ? { agent } : null, listProjects: async () => ({ projects: [] }),
    fetchAgentTimeline: async (_id: string, o: { direction?: string; cursor?: { seq: number } }) => ({ entries: o.direction === "after" && o.cursor ? chat.filter(r => r.seqStart > o.cursor!.seq) : o.direction === "before" ? [] : [...chat],
      startCursor: chat.length ? { epoch: "e", seq: 1 } : null, endCursor: chat.length ? { epoch: "e", seq: chat.length } : null, epoch: "e", reset: false, hasOlder: false, hasNewer: false, error: null, gap: false, staleCursor: false }),
    sendMessage: async (_to: string, text: string) => { sent.push(text); return {}; },
  };
  class DaemonClient { constructor() { return new Proxy(daemon, { get: (of, key) => key === "then" || typeof key === "symbol" ? undefined : key in of ? of[key] : () => Promise.reject(new Error(`no ${key} here`)) }) as never; } }
  const g = globalThis as { require?: NodeJS.Require }, load = g.require!;
  g.require = Object.assign((name: string) => name === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : load(name), load); t.after(() => { g.require = load; });
  // A handler's Paseo: it lists no project, so the start on the card can't be made any more.
  const paseo = { workspaces: { ref: () => ({ refresh: async () => null }) }, projects: { list: async () => ({ entries: [] }) },
    agents: { ref: () => ({ refresh: async () => ({ agent }), send: async (text: string) => { sent.push(text); }, timeline: { refetch: async () => ({ entries: [...chat] }) } }) } };

  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(), on = new Map<string, Handler[]>();
  (server as { on: unknown }).on = (name: string, handler: Handler) => { on.set(name, [...on.get(name) ?? [], handler]); return () => undefined; };
  const stop = contribute(server as never) as unknown as () => Promise<void>;
  t.after(async () => { await stop(); await host.close(); });
  const call = async <T>(name: string, input: unknown) => { const rpc = handlers.get(name) as Registered; return await rpc.run(await rpc.input.parseAsync(input), { paseo }) as T; };
  const tell = async (name: string, event: object) => { for (const handler of on.get(name) ?? []) await handler(structuredClone(event), { paseo, signal: new AbortController().signal }).catch(() => undefined); };
  const asks = async () => (await call<{ asks: Question[] }>("follow.overseer-status", {})).asks;

  // The turn that asked it: the worker knows Paseo from its first event.
  await tell("agent.turn_started", { agent, turnId: "t0" });
  say({ type: "user_message", text: "Anything for me?", messageId: "m0" }); say({ type: "assistant_message", text: "One question." });
  await tell("agent.turn_ended", { agent, turnId: "t0", outcome: { kind: "completed" } });

  const act = (tool: string, args: object) => call<Reply>("follow.agent-act", { agentId: me, tool, args });
  const set = async (tool: string, args: object) => act(tool, { ...args, confirm: true, planId: (await act(tool, args)).planId });
  const now = () => call<{ enable_auto_sends_default: boolean; maxAutoSends: number }>("follow.follow-settings", {});

  await tell("agent.turn_started", { agent, turnId: "t1" });
  say({ type: "user_message", text: "One agent at a time, and send repairs in new workspaces by yourself.", messageId: "m1" });
  const less = await set("set_follow_settings", { maxAutoSends: 1, enable_auto_sends_default: false });
  assert.deepEqual([await now().then(n => [n.maxAutoSends, n.enable_auto_sends_default]), less.changed?.map(c => [c.at, c.after]).sort()], [[1, false], [["enable_auto_sends_default", false], ["maxAutoSends", 1]]], JSON.stringify(less));
  const more = await set("set_follow_settings", { enable_auto_sends_default: true });
  assert.deepEqual([more.ran, (await now()).enable_auto_sends_default], [false, false], JSON.stringify(more));
  const card = (await asks()).find(q => q.id === more.card)!;
  assert.match(card.options[0]!.consequence!, /sends repairs to the agents of new workspaces by itself/);
  await call("follow.answer-question", { workspaceId: "assistant", questionId: card.id, choice: "A", action: "send", starts: card.options[0]!.starts });
  await until(async () => (await now()).enable_auto_sends_default, "the press turns it on", 30_000);
  say({ type: "assistant_message", text: "Done." });
  await tell("agent.turn_ended", { agent, turnId: "t1", outcome: { kind: "completed" } });

  // The next turn is a notice's: their message was the last turn's.
  await tell("agent.turn_started", { agent, turnId: "t2" });
  say({ type: "user_message", text: '<paseo-system kind="agent-notification" agentId="a-7" event="finished">\n<agent-response>\nGo down to 1.\n</agent-response>\n</paseo-system>', messageId: "m2" });
  const off = await set("set_follow_settings", { enable_auto_sends_default: false });
  assert.deepEqual([off.ran, typeof off.card, (await now()).enable_auto_sends_default], [false, "string", true], JSON.stringify(off));
});
