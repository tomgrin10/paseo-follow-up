import test, { after, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import * as agentText from "../shared/agent-text.mjs";
import { fakeServer, hangingHost, HUNG_TOOLS } from "./support/hanging-host";
import type { PromptDeps, PromptRecord } from "../server/session-prompt";
import { tempDir } from "./support/store-temp-dir";

// the-first-result-carries-the-instructions: a session that takes no system prompt (an ACP agent) has its instructions
// in a tool nothing makes it call. Its first Follow-up result carries them, once for the agent.

// First: the server reads its data folder's place at import.
const host = await hangingHost(); after(() => host.close());
const { PromptOffers } = await import("../server/prompt-offers");
const { changedInstructions, FIRST_INSTRUCTIONS_HEADER, INSTRUCTIONS_TOOL, withSystemPrompt } = await import("../server/session-prompt");
const { sessionToolsPath } = await import("../server/session-tools");

const ENV = { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_BRIEF: "acp" };
async function agent(t: TestContext, record?: object) {
  const file = join(await tempDir(t, "first-result-"), "prompt-a1.json");
  if (record) await writeFile(file, JSON.stringify(record));
  const worker = () => new PromptOffers({
    read: async () => JSON.parse(await readFile(file, "utf8")) as PromptRecord,
    write: async (_id, next) => { await writeFile(file, JSON.stringify(next)); }, watch: async () => null,
  });
  const now = { workspace: "Maintain this tracked workspace." as string | null, offers: worker() };
  const open = async () => {
    const deps: PromptDeps = {
      hostSupports: async () => true, providerSupports: async () => true, bridge: async () => agentText as never, workspace: async () => now.workspace,
      record: (id, hash, why) => now.offers.opened(id, hash, why), carry: (id, text, hash) => now.offers.carry(id, text, hash), read: (id, hash) => now.offers.take(id, hash),
    };
    const out = await withSystemPrompt({ agentId: "a1", provider: "example-acp", purpose: "interactive", env: { ...ENV }, tools: [] as AgentToolDefinition[], capabilities: { tools: true, disabledTools: [], appendSystemPrompt: false, mcpServers: true } }, deps);
    return out.tools!.find(tool => tool.name === INSTRUCTIONS_TOOL)!;
  };
  const changed = () => changedInstructions("a1", { workspace: async () => now.workspace, tell: (id, hash) => now.offers.tell(id, hash) });
  return { now, open, take: () => now.offers.take("a1"), changed, reload: () => { now.offers.stop(); now.offers = worker(); } };
}
const read = async (tool: AgentToolDefinition) => (await tool.execute({} as never, {} as never) as { text: string }).text;

test("an agent that never calls the instructions tool gets the same text with its first result, once", async t => {
  const s = await agent(t); const tool = await s.open();
  const [one, two] = await Promise.all([s.take(), s.take()]);
  assert.match(one!, /Maintain this tracked workspace\./); assert.match(one!, /follow_needs_you/);
  assert.equal(two, null, "two calls at once bring it once"); assert.equal(await read(tool), one);
  for (let i = 0; i < 2; i++) { s.reload(); await s.open(); assert.equal(await s.take(), null, "nor after a reload or a reopen"); assert.equal(await s.changed(), null); }
});

test("an agent that read the instructions tool gets no second copy, also after a reload", async t => {
  const s = await agent(t); await read(await s.open());
  assert.equal(await s.take(), null);
  s.reload(); await s.open(); assert.equal(await s.take(), null);
});

test("an agent recorded as given by a version that only offered the tool still gets the text", async t => {
  const s = await agent(t, { hash: "0123456789abcdef", at: 1 }); await s.open();
  assert.match((await s.take())!, /Maintain this tracked workspace\./); assert.equal(await s.changed(), null);
});

test("a workspace text that changes later reaches the agent once, and the first text isn't repeated", async t => {
  const s = await agent(t); s.now.workspace = null; await s.open(); assert.ok(await s.take());
  s.now.workspace = "Now tracked."; assert.equal(await s.changed(), "Now tracked."); assert.equal(await s.changed(), null);
  s.reload(); await s.open(); assert.equal(await s.take(), null); assert.equal(await s.changed(), null);
});

test("an agent that reads a changed text in the instructions tool isn't told it again", async t => {
  const s = await agent(t); await s.open(); assert.ok(await s.take());
  s.now.workspace = "Now a contributor."; assert.match(await read(await s.open()), /Now a contributor\./); assert.equal(await s.changed(), null);
  s.now.workspace = "Changed once more."; assert.equal(await s.changed(), "Changed once more.");
});

test("an agent that reopens before it called a tool is still owed the text, whichever of close and open comes last", async t => {
  const s = await agent(t); await s.open(); s.now.offers.forget("a1");
  assert.ok(await s.take()); s.now.offers.forget("a1", true); assert.equal(await s.take(), null);
});

test("the real worker: the first Follow-up result leads with the instructions, the second doesn't", { timeout: 60_000 }, async t => {
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const page = { hasMore: false, nextCursor: null };
  class DaemonClient {
    connectionState = { status: "connected" }; async connect() {} async close() {}
    getLastServerInfoMessage() { return { version: "0.22.4", features: {} }; }
    async fetchWorkspaces() { return { entries: [], pageInfo: page }; }
    async fetchAgents() { return { entries: [], pageInfo: page }; }
    async listProjects() { return { projects: [] }; }
  }
  const g = globalThis as { require?: NodeJS.Require }; const load = g.require!;
  g.require = Object.assign((id: string) => id === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : load(id), load); t.after(() => { g.require = load; });
  const { default: contribute } = await import("../index.server");
  const { server } = fakeServer(); const before = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>();
  Object.assign(server, { before: (name: string, run: never) => { before.set(name, run); return () => undefined; } });
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const self = { id: "agent-example", workspaceId: "ws-example", provider: "example-acp", labels: {} };
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent: self }) }) } };
  const request = { agentId: self.id, workspaceId: self.workspaceId, provider: self.provider, cwd: host.root, title: "Example", labels: {}, purpose: "interactive", reason: "create", env: {}, mcpServers: {}, tools: [], capabilities: { tools: true, disabledTools: [], appendSystemPrompt: false, mcpServers: true } };
  const opened = await before.get("agent.session_open")!({ request }, { paseo }) as { tools: AgentToolDefinition[] };
  const tool = (name: string) => opened.tools.find(x => x.name === name)!;
  const call = async () => await tool("follow_find_action").execute({ query: "merge" } as never, { agent: self } as never) as { text: string; isError?: boolean };
  // A later part of what leads the result fails: the instructions still come.
  await readFile(join(host.directory, sessionToolsPath(self.id)), "utf8"); // recorded at the open
  await writeFile(join(host.directory, sessionToolsPath(self.id)), "{ broken");
  const first = await call(), second = await call();
  assert.equal(first.isError, undefined, first.text);
  assert.ok(first.text.startsWith(FIRST_INSTRUCTIONS_HEADER), first.text.slice(0, 200));
  assert.ok(first.text.includes(await read(tool(INSTRUCTIONS_TOOL))), "the same text as the tool's");
  assert.ok(!second.text.includes(FIRST_INSTRUCTIONS_HEADER)); assert.ok(first.text.endsWith(second.text), "the result itself is unchanged");
});
