import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { askOf } from "../server/spoken-decisions";
import type { Brief } from "../shared/brief";
import type { Question } from "../shared/questions";
import { fakeServer, hangingHost, type Registered } from "./support/hanging-host";
import { FIXTURE } from "./support/sample-input";
import { seed } from "./support/seed";
import { until } from "./support/until";
import { serveWorkerPaseo } from "./support/worker-paseo";

// a-spoken-answer-allows-nothing on the real worker. Its own file: the host is made before anything imports the worker. Invented data only.
test("the voice plugin reads the list and answers a question and a card, each once, and an agent can do neither", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close()); await seed(host.directory, 2);
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(), stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const paseo = { agents: { ref: () => ({ refresh: async () => null }) } }; let vouches = true; const asked: any[] = [];
  const pageInfo = { hasMore: false, nextCursor: null }, now = new Date().toISOString();
  t.after(serveWorkerPaseo(paseo, { listProjects: async () => ({ projects: [], entries: [] }), fetchWorkspaces: async () => ({ entries: [{ id: FIXTURE.workspaceId, projectId: "p", name: "Fern shelf", workspaceDirectory: host.root, archivedAt: null }], pageInfo }),
    fetchAgents: async () => ({ entries: [{ agent: { id: FIXTURE.agentId, workspaceId: FIXTURE.workspaceId, title: "Moss", provider: "pi", status: "idle", createdAt: now, updatedAt: now, labels: {}, archivedAt: null } }], pageInfo }), invokePluginRpc: (async (...of: unknown[]) => { asked.push(of); return { v: 1, counts: vouches }; }) as never }));
  const call = (name: string, input: unknown, context: object = { paseo }) => { const h = handlers.get(name) as Registered; return h.input.parseAsync(input).then(i => h.run(i, context as never)) as Promise<any>; };
  const read = async <T>(file: string) => JSON.parse(await readFile(join(host.directory, file), "utf8")) as T;
  const agent = { paseo, actor: { kind: "agent", agentId: "moss", title: null } };
  await assert.rejects(call("follow.spoken-decisions", { v: 1 }, agent), /Only the voice plugin/);

  const { decisions } = await call("follow.spoken-decisions", { v: 1 }), q = decisions.find((d: any) => d.ask?.question === "Ship it?");
  assert.equal(q?.way, "voice", JSON.stringify(decisions)); assert.equal(q.agentId, FIXTURE.agentId);
  const say = (receipt: string, ask: { ref: string; mark: string }, pick: string, words = "", context?: object) => call("follow.answer-spoken", { v: 1, receipt, ref: ask.ref, mark: ask.mark, pick, words }, context);
  await assert.rejects(say("receipt-0000000000000001", q.ask, "B", "", agent), /Only the voice plugin/);
  vouches = false; assert.deepEqual(await say("receipt-0000000000000001", q.ask, "B"), { result: "not-vouched" }); vouches = true;
  assert.deepEqual(await say("receipt-0000000000000001", q.ask, "B"), { result: "recorded" }); assert.deepEqual(await say("receipt-0000000000000001", q.ask, "B"), { result: "recorded", again: true });
  assert.deepEqual(asked.filter(a => a[1] === "voice.vouch").length, 3);
  const stored = async () => (await read<{ workspaces: { questions: Question[] }[] }>("state.json")).workspaces[0]!.questions[0]!;
  await until(async () => !!(await stored()).answer, "the answer on disk"); assert.equal((await stored()).answer!.agentId, "voice"); assert.equal((await stored()).spoken!.receipt, "receipt-0000000000000001", "with its receipt");
  assert.ok(!(await call("follow.spoken-decisions", { v: 1 })).decisions.some((d: any) => d.ask?.question === "Ship it?"));

  const brief = (await read<{ entries: Record<string, { brief: Brief }> }>("inbox.json")).entries[FIXTURE.agentId]!.brief, card = askOf({ agentId: FIXTURE.agentId, b: brief });
  assert.deepEqual(await say("receipt-0000000000000003", { ...card, mark: "0" }, "A"), { result: "changed" });
  assert.deepEqual(await say("receipt-0000000000000003", card, "A"), { result: "recorded" }); assert.deepEqual(await say("receipt-0000000000000003", card, "A"), { result: "recorded", again: true });
  assert.deepEqual(await say("receipt-0000000000000003", card, "B"), { result: "other-content" }); assert.deepEqual(await say("receipt-0000000000000004", card, "A"), { result: "gone" });
  type Sent = { by: string; text: string }; let queue: Sent[] = []; await until(async () => (queue = Object.values((await read<{ items: Sent[] }>("queue.json")).items)).length >= 2, "both messages in the queue");
  for (const i of queue) { assert.equal(i.by, "agent:voice"); assert.match(i.text, /They said it by voice/); }
});
