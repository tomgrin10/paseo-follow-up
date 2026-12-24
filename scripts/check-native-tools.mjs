// Native tools check (1.4.0-beta.2): Follow-up's tools reach agents through Paseo's own MCP, with no per-agent
// follow-up process.
//
// Starts an isolated Paseo daemon (never the user's) with its agent MCP on, installs the fixture provider and the
// packed plugin, creates N root agents and reads each agent's launch config: how many carry a follow-up stdio
// server (one node mcp.mjs per agent once a real Claude/Codex runs it) and how many get the daemon's MCP. Then it
// calls Follow-up's tools over that MCP as the first agent, the way Claude or Codex would.
//
//   node scripts/check-native-tools.mjs [--agents 10] [--stdio] [--hand-off] [--json]
//
// --stdio forces the per-agent bridge (the pre-1.4.0-beta.2 behaviour) for comparison.
// --hand-off runs only the case of an agent that starts another agent.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { freePort } from "./free-port.mjs";
import { openSync } from "node:fs";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createPaseoApi } from "@getpaseo/client";
import { harness, spawnDaemon } from "./harness.mjs";
import { harnessEnv, harnessConfig } from "./harness-env.mjs";
import { linkRuntimeDeps } from "./plugin-deps.mjs";
await harness();

const exec = promisify(execFile);
let version = "";
try { version = (await exec("paseo", ["--version"], { timeout: 30_000 })).stdout; } catch {
  const message = "native tools check: the paseo CLI isn't on PATH (npm i -g $(node scripts/pins.mjs --npm @getpaseo/cli)).";
  if (process.env.CI) { console.error(`${message} Required in CI.`); process.exit(1); }
  console.warn(`${message} Skipping.`); process.exit(0);
}
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const N = Number(arg("agents", "10")); const STDIO = process.argv.includes("--stdio"); const HAND_OFF = process.argv.includes("--hand-off");
// From this Paseo (getpaseo/paseo#10106) an open session gets a reloaded plugin's tools again at its next MCP request.
const parts = text => /(\d+)\.(\d+)\.(\d+)/.exec(text ?? "")?.slice(1).map(Number);
const host = parts(version); assert.ok(host, `paseo --version names a version: ${version}`);
const since = parts(/TOOLS_REATTACH_SINCE = "(.*)";/.exec(await readFile("server/host-features.ts", "utf8"))?.[1]);
assert.ok(since, "server/host-features.ts names the first Paseo that re-attaches tools");
const REATTACHES = (host[0] - since[0] || host[1] - since[1] || host[2] - since[2]) >= 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const root = await mkdtemp(join(tmpdir(), "follow-native-"));
const home = join(root, "home"); const fixture = join(root, "fixture"); const plugin = join(root, "plugin");
const port = await freePort(); const url = `ws://127.0.0.1:${port}/ws`;
const env = harnessEnv(root, { home, set: { PASEO_DAEMON_URL: url, PASEO_RELAY_ENABLED: "false",
  FOLLOW_UP_TOOL_PROVIDERS: "claude,codex,followup-fixture", ...(STDIO ? { FOLLOW_UP_FORCE_STDIO: "1" } : {}) } });
const cli = async (...args) => JSON.parse((await exec("paseo", ["--home", home, "--json", ...args], { env, timeout: 120_000, maxBuffer: 8 << 20 })).stdout);
let daemon = null; let client = null;

/** One MCP JSON-RPC exchange over streamable HTTP (JSON or SSE replies). */
async function mcp(server, session, body) {
  const response = await fetch(server.url, { method: "POST", headers: { ...server.headers, "content-type": "application/json", accept: "application/json, text/event-stream", ...(session.id ? { "mcp-session-id": session.id } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", ...body }) });
  session.id = response.headers.get("mcp-session-id") ?? session.id;
  const text = await response.text();
  if (body.id === undefined) return null;
  const json = text.trim().startsWith("{") ? JSON.parse(text) : JSON.parse(text.split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5)).pop());
  if (json.error) throw new Error(`${body.method}: ${json.error.message}`);
  return json.result;
}
/** An agent's MCP session on the daemon, from its launch config. */
async function openMcp(config) {
  const server = Object.values(config.mcpServers ?? {}).find(s => s?.type === "http"); const session = {};
  await mcp(server, session, { id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "follow-native-check", version: "1" } } });
  await mcp(server, session, { method: "notifications/initialized" });
  return body => mcp(server, session, body);
}
const statusCall = id => ({ id, method: "tools/call", params: { name: "follow_workspace_status", arguments: {} } });

// Workspace instructions that changed since a session's system prompt lead its next tool result, once (docs/hooks.md).
const headerSource = /CHANGED_INSTRUCTIONS_HEADER = (".*");/.exec(await readFile("server/session-prompt.ts", "utf8"))?.[1];
assert.ok(headerSource, "server/session-prompt.ts names the changed-instructions header");
const changedHeader = JSON.parse(headerSource);
/** A tool result where no instructions changed: JSON alone. */
function unchanged(text, where) {
  assert.ok(!text.includes(changedHeader), `${where}: the changed-instructions header, though nothing changed`);
  return JSON.parse(text);
}
/** A tool result after the instructions changed: the header, exactly the text now recorded as given, then the JSON. */
async function changed(text, agentId, where) {
  assert.ok(text.startsWith(`${changedHeader}\n\n`), `${where}: the new instructions lead the result; got: ${text.slice(0, 200)}`);
  const end = text.lastIndexOf("\n\n"); // the JSON is one line
  const given = text.slice(changedHeader.length + 2, end);
  const { hash } = JSON.parse(await readFile(join(home, "plugin-data/follow-up/hook-state", `prompt-${agentId}.json`), "utf8"));
  assert.equal(createHash("sha256").update(given).digest("hex").slice(0, 16), hash, `${where}: only the recorded instructions come between the header and the JSON`);
  return JSON.parse(text.slice(end + 2));
}

/** A tool call's JSON reply. Follow-up can put changed session instructions before it, in the same text or its own part. */
const replyJson = reply => {
  const text = (reply.content ?? []).map(p => p.text ?? "").join("\n");
  for (let at = text.startsWith("{") ? 0 : text.indexOf("\n{") + 1; at > 0 || text.startsWith("{"); at = text.indexOf("\n{", at) + 1) {
    try { return JSON.parse(text.slice(at)); } catch {}
    if (text.indexOf("\n{", at) < 0) break;
  }
  throw new Error(`no JSON in the reply: ${text.slice(0, 300)}`);
};

try {
  await mkdir(home, { recursive: true }); await mkdir(fixture, { recursive: true }); await mkdir(plugin);
  await writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, mcp: true })));
  await writeFile(join(fixture, "paseo-plugin.json"), JSON.stringify({ id: "followup-fixture", requirements: { paseo: ">=0.11.0" } }));
  await writeFile(join(fixture, "index.server.ts"), await readFile("scripts/fixture-provider.ts", "utf8"));
  const packed = JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { timeout: 60_000 })).stdout)[0];
  await exec("tar", ["-xzf", join(root, packed.filename), "--strip-components=1", "-C", plugin]);
  await linkRuntimeDeps(plugin);
  daemon = spawnDaemon(["daemon", "run", "--home", home], { env, stdio: ["ignore", openSync(join(root, "daemon.log"), "a"), openSync(join(root, "daemon.log"), "a")] });
  for (let i = 0; i < 120; i++) { try { await cli("workspace", "ls"); break; } catch { assert.equal(daemon.exitCode, null, "isolated daemon exited"); if (i === 119) throw new Error("isolated daemon did not start"); await sleep(250); } }
  client = new DaemonClient({ url, clientId: "follow-native-check", clientType: "cli", reconnect: { enabled: false }, suppressSendErrors: true }); await client.connect();
  await cli("plugin", "install", fixture);
  await cli("plugin", "install", plugin);
  // Untracked roots first, so each first session takes the root-agent path; the default-tracked case comes last.
  await client.invokePluginRpc("follow-up", "follow.set-follow-settings", { enable_follow_every: false });
  const api = createPaseoApi(client);
  const created = [];
  for (let i = 0; i < N; i++) {
    const dir = join(root, "projects", `w${i}`); await mkdir(dir, { recursive: true });
    const w = await api.workspaces.create({ title: `Synthetic workspace ${i}`, source: { kind: "directory", path: dir } });
    const a = await w.agents.create({ config: { provider: "followup-fixture/fixture", model: "fixture", modeId: "default" }, title: `Synthetic agent ${i}` });
    created.push({ workspaceId: w.id, agentId: a.id });
  }
  await sleep(1_500);
  const configs = await Promise.all(created.map(async ({ agentId }) => JSON.parse(await readFile(join(home, `fixture-agent-config-${agentId}.json`), "utf8"))));
  const stdioServers = configs.filter(c => c.mcpServers?.["follow-up"]?.type === "stdio").length;
  const paseoMcp = configs.filter(c => Object.values(c.mcpServers ?? {}).some(s => s?.type === "http")).length;
  const result = { mode: STDIO ? "stdio" : "native", agents: N, followUpStdioServers: stdioServers, agentsWithPaseoMcp: paseoMcp, followTools: 0, call: null };
  // Call Follow-up's tools over the daemon's MCP as the first agent, after tracking its workspace.
  const server = Object.values(configs[0].mcpServers ?? {}).find(s => s?.type === "http");
  if (server && !HAND_OFF) {
    await client.invokePluginRpc("follow-up", "follow.activate", { workspaceId: created[0].workspaceId });
    const call = await openMcp(configs[0]);
    const tools = (await call({ id: 2, method: "tools/list" })).tools.map(t => t.name);
    result.followTools = tools.filter(n => n.startsWith("follow_")).length;
    if (!STDIO) {
      assert.ok(tools.includes("follow_workspace_status") && tools.includes("follow_register_pr"), `follow_ tools listed: ${tools.join(", ")}`);
      // The session opened untracked. Where its system prompt carries the workspace's instructions (Paseo 0.17+), it had
      // none until activate, so the first result brings them, once. An older host's session has no such prompt to change.
      const prompted = !!configs[0].env?.FOLLOW_UP_SYSTEM_PROMPT?.split(",").includes("workspace");
      const reply = (await call(statusCall(3))).content[0].text;
      const status = prompted ? await changed(reply, created[0].agentId, "first call after activate") : unchanged(reply, "first call, no system prompt");
      unchanged((await call(statusCall(4))).content[0].text, "second call after activate");
      assert.equal(status.id, created[0].workspaceId, "the daemon's caller identity resolves the agent's own workspace");
      result.call = { tool: "follow_workspace_status", workspaceId: status.id, detail: status.detail };

      // A plugin reload (every update) drops request.tools from open sessions. Before Paseo 0.17.5 they come back only when
      // the session reopens, which it does before that agent's next prompt.
      const data = join(home, "plugin-data/follow-up");
      const instanceBefore = JSON.parse(await readFile(join(data, "tools-instance.json"), "utf8")).instance;
      await cli("plugin", "reload", "follow-up");
      let instanceAfter = instanceBefore;
      for (let i = 0; i < 80 && instanceAfter === instanceBefore; i++) { await sleep(250); instanceAfter = JSON.parse(await readFile(join(data, "tools-instance.json"), "utf8").catch(() => "{}")).instance ?? instanceBefore; }
      assert.notEqual(instanceAfter, instanceBefore, "the reloaded worker records a new instance");
      // The worker says so to the hook, from the version of the daemon it is connected to.
      const saysReattaches = async () => JSON.parse(await readFile(join(data, "tools-instance.json"), "utf8")).reattaches === true;
      for (let i = 0; i < 80 && await saysReattaches() !== REATTACHES; i++) await sleep(250);
      assert.equal(await saysReattaches(), REATTACHES, "the worker marks whether this Paseo re-attaches tools");
      const attachedBy = async () => JSON.parse(await readFile(join(data, "hook-state", `native-${created[0].agentId}.json`), "utf8")).instance;
      if (REATTACHES) {
        // Mid-turn: the first call brings the new worker's tools, and its marker says so to the hook.
        const midTurn = unchanged((await call(statusCall(5))).content[0].text, "mid-turn after the reload");
        assert.equal(midTurn.id, created[0].workspaceId, "the re-attached tool answers mid-turn");
        assert.equal(await attachedBy(), instanceAfter, "the hook sees the tools as attached by the new worker");
      } else {
        // Mid-turn: the old registration is gone, and the hook can tell (its marker names the previous worker)...
        const stale = await call(statusCall(5)).then(r => r?.isError ? r.content?.[0]?.text ?? "error" : null, error => error.message);
        assert.match(stale ?? "", /not found|unavailable/i, "the detached tool fails until the session reopens");
        assert.equal(await attachedBy(), instanceBefore, "the hook sees the tools as detached");
      }
      // ...and the bridge the hook points to works meanwhile, with the agent's own launch environment.
      for (let i = 0; i < 80; i++) { try { await readFile(join(data, "mcp.mjs")); if (JSON.parse(await readFile(join(data, "hooks-enabled.json"), "utf8")).expiresAt > Date.now()) break; } catch {} await sleep(250); }
      const bridged = unchanged((await exec(process.execPath, [join(data, "mcp.mjs"), "call", "workspace_status", "{}", "--compact"], { env: { ...env, ...configs[0].env, PASEO_DAEMON_URL: url, PASEO_HOME: home }, timeout: 60_000 })).stdout, "the bridge");
      assert.equal(bridged.id, created[0].workspaceId, "the bridge serves the same tool mid-turn");
      // The next prompt reopens the session under the new worker, and the native tools answer again. Where the tools came
      // back already, the reopened session is the one whose system prompt has the instructions activate brought.
      await client.sendAgentMessage(created[0].agentId, "Synthetic follow-up prompt");
      let reopened = null;
      for (let i = 0; i < 80 && !reopened; i++) {
        await sleep(250); if (await attachedBy() !== instanceAfter) continue;
        const config = JSON.parse(await readFile(join(home, `fixture-agent-config-${created[0].agentId}.json`), "utf8"));
        if (!REATTACHES || config.systemPrompt !== configs[0].systemPrompt) reopened = config;
      }
      assert.ok(reopened, "the session reopened under the reloaded worker");
      const again = unchanged((await (await openMcp(reopened))(statusCall(2))).content[0].text, "the reopened session");
      assert.equal(again.id, created[0].workspaceId, "follow_workspace_status works again after the reload");
      result.reload = { midTurnNative: REATTACHES ? "ok (re-attached)" : "fails (detached)", midTurnBridge: "ok", afterNextPrompt: "ok" };
    }
  }
  // Invariant 118 (an-agent-s-first-session-gets-its-tools): Paseo opens a new agent's first session before it lists the
  // agent. A brand-new main agent in a workspace Follow-up follows by default gets its tools and the bridge on that first
  // session, and its workspace is tracked with it as the main agent.
  await client.invokePluginRpc("follow-up", "follow.set-follow-settings", { enable_follow_every: true });
  const trackedDir = join(root, "projects", "tracked"); await mkdir(trackedDir, { recursive: true });
  const trackedWorkspace = await api.workspaces.create({ title: "Synthetic tracked workspace", source: { kind: "directory", path: trackedDir } });
  const trackedAgent = await trackedWorkspace.agents.create({ config: { provider: "followup-fixture/fixture", model: "fixture", modeId: "default" }, title: "Synthetic tracked agent" });
  const first = JSON.parse(await readFile(join(home, `fixture-agent-config-${trackedAgent.id}.json`), "utf8"));
  assert.ok(first.env?.FOLLOW_UP_TOOLS, "a brand-new main agent's first session gets Follow-up's tools");
  assert.ok(first.env?.FOLLOW_UP_CLI, "and the bridge");
  const tracked = (await client.invokePluginRpc("follow-up", "follow.get", { workspaceId: trackedWorkspace.id })).workspace;
  assert.equal(tracked?.mainAgentId, trackedAgent.id, "its workspace is tracked from that first session");
  if (!STDIO) {
    const own = unchanged((await (await openMcp(first))(statusCall(2))).content[0].text, "a session tracked from the start");
    assert.equal(own.id, trackedWorkspace.id, "its first call answers for its own workspace");
  }
  result.firstSession = { tools: first.env.FOLLOW_UP_TOOLS, tracked: true };
  // a-hand-off-carries-its-task, a-task-s-agent-updates-its-task: an agent another agent starts with Paseo's create_agent links to the task its brief names,
  // and registers that task's PR itself. Paseo keeps such a brief as an agent note, so only a real daemon proves the path.
  if (!STDIO) {
    const asAgent = async agentId => {
      const config = JSON.parse(await readFile(join(home, `fixture-agent-config-${agentId}.json`), "utf8"));
      const at = Object.values(config.mcpServers ?? {}).find(s => s?.type === "http"); const session = {}; let id = 1;
      await mcp(at, session, { id: id++, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "follow-native-check", version: "1" } } });
      await mcp(at, session, { method: "notifications/initialized" });
      const raw = async (name, args) => {
        const reply = await mcp(at, session, { id: id++, method: "tools/call", params: { name, arguments: args } });
        if (reply.isError) throw new Error(`${name}: ${reply.content?.map(p => p.text).join(" ")}`);
        return reply;
      };
      const call = async (name, args) => { const reply = await raw(name, args); return reply.structuredContent ?? replyJson(reply); };
      return Object.assign(call, { text: async (name, args) => (await raw(name, args)).content?.map(p => p.text ?? "").join("\n") ?? "" });
    };
    const main = await asAgent(trackedAgent.id);
    const made = await main("follow_update_obligation", { title: "Tidy the copy", status: "working" });
    const taskId = (made.obligation ?? made).id;
    const child = await main("create_agent", { title: "Copy tidier", provider: "followup-fixture/fixture", initialPrompt: `Task ${taskId.slice(0, 8)}: tidy the copy.`, relationship: { kind: "subagent" }, workspace: { kind: "current" } });
    const childId = child.agentId ?? child.id;
    const task = async () => (await client.invokePluginRpc("follow-up", "follow.get", { workspaceId: trackedWorkspace.id })).workspace.obligations.find(o => o.id === taskId);
    for (let i = 0; i < 60 && !(await task())?.linked?.length; i++) await sleep(250);
    assert.deepEqual((await task()).linked?.map(l => l.agentId), [childId], "the agent another agent started is linked to the task its brief names");
    const worker = await asAgent(childId);
    await worker("follow_register_pr", { repo: "example/app", number: 7, stack: "tidy-copy" });
    const pr = (await client.invokePluginRpc("follow-up", "follow.get", { workspaceId: trackedWorkspace.id })).workspace.prs.find(p => p.number === 7);
    assert.equal(pr?.registeredAgentId, childId, "and registers its task's PR as its owner");
    // the-task-is-the-report: the main agent (no hook runs in this provider) hears the update in its next Follow-up reply,
    // once; in the dry run it hears nothing and task-updates.jsonl has the words.
    const report = (status, evidence) => worker.text("follow_update_obligation", { id: taskId, status, evidence });
    const look = () => main.text("follow_workspace_status", {});
    assert.doesNotMatch(await report("working", "Half the copy tidied"), /will hear this/, "a dry run promises nothing");
    assert.doesNotMatch(await look(), /since you last heard/, "a dry run says nothing");
    const updateLog = async () => (await readFile(join(home, "plugin-data/follow-up/task-updates.jsonl"), "utf8")).trim().split("\n").map(l => JSON.parse(l));
    assert.deepEqual((await updateLog()).map(l => [l.how, l.dryRun]), [["reply", true]], "and logs it");
    await client.invokePluginRpc("follow-up", "follow.set-agent-setting", { task_updates: { dry_run: false } });
    assert.match(await report("done", "Copy tidied and checked"), /will hear this/, "live: the agent is told no message is needed");
    assert.match(await look(), /1 task was updated since you last heard:\n- Done: .*Copy tidied and checked/, "the main agent hears it");
    assert.doesNotMatch(await look(), /since you last heard/, "once");
    result.handOff = { linked: true, registered: true, heard: true };
  }
  const pid = Number((await readFile(join(home, "plugin-data/follow-up/worker.lock"), "utf8").catch(() => "")).split(":")[0]);
  if (pid > 0) result.workerRssMb = Math.round(Number(/VmRSS:\s+(\d+)/.exec(await readFile(`/proc/${pid}/status`, "utf8"))[1]) / 1024);
  if (STDIO) assert.equal(stdioServers, N, "stdio mode: one bridge per root agent"); else { assert.equal(stdioServers, 0, "native mode: no per-agent bridge"); if (!HAND_OFF) assert.equal(result.followTools > 0, true); }
  console.log(process.argv.includes("--json") ? JSON.stringify(result) : result);
} catch (error) { process.exitCode = 1; throw error; } finally {
  await client?.close().catch(() => {});
  if (daemon && daemon.exitCode === null) { daemon.kill("SIGTERM"); await new Promise(r => daemon.once("exit", r)); }
  if (process.exitCode && process.exitCode !== 0) console.error(`daemon log: ${join(root, "daemon.log")}`); else await rm(root, { recursive: true, force: true });
}
