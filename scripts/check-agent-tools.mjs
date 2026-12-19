// A real agent sees Follow-up's tools (`a-real-agent-sees-the-tools`, test:install). No model, no credentials.
//
// Packs Follow-up, installs it into an isolated in-process Paseo daemon (its agent MCP on), and starts one real Claude
// agent: the `claude` CLI on PATH, the one CI and harness-slot pin in scripts/agent-pins.json. Its model calls go to a
// local fake Anthropic API (ANTHROPIC_BASE_URL) that records each request and answers with one plain line. The check
// passes when a request the CLI sent lists every tool the daemon attached to that agent as mcp__paseo__<name>: the
// CLI reached Paseo's MCP, agreed on a protocol and listed the tools, as on a developer's host.
//
// 2026-12-17: CI pinned claude 2.1.300 (asks for MCP 2026-07-28) beside Paseo 0.15.2 (serves through 2025-11-25), so a
// real agent on CI's pins got no Paseo tools at all; nothing on CI noticed, because check-install drives a fixture
// provider, check-native-tools speaks MCP itself, and check-wait skips without a login. A refused protocol fails here at
// once with both versions named (AgentMcpMismatch), and the CLIs on PATH must be the pinned ones.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { freePort } from "./free-port.mjs";
import { harness, onShutdown } from "./harness.mjs";
import { agentMcpGuard, agentVersions, PROVIDER_REFRESH_MS } from "./harness-agents.mjs";
import { harnessEnv, applyEnv, harnessConfig, harnessDaemonProviders, assertProviderStubsUnused } from "./harness-env.mjs";
import { linkRuntimeDeps } from "./plugin-deps.mjs";
import { readPins, installedDrift } from "./pins.mjs";

const exec = promisify(execFile);
const source = fileURLToPath(new URL("../", import.meta.url));
// The CLIs on PATH are the pinned pair, or the check names the drift and the fix before it starts anything.
// --any-cli skips that, to ask whether some other CLI pair agrees (e.g. a claude you are about to pin).
const drift = process.argv.includes("--any-cli") ? [] : await installedDrift(readPins(), (command, args) => exec(command, args, { timeout: 30000 }).then(r => r.stdout));
if (drift.length) { console.error(`FAIL check-agent-tools: ${drift.join("; ")}. Install the pins: scripts/agent-pins.json (CI: node scripts/pins.mjs --npm; harness: node ~/paseo-harness/tools/install-agent-clis.mjs scripts/agent-pins.json)`); process.exit(1); }

await harness();
const { createPaseoDaemon, BUILTIN_PROVIDER_IDS, DaemonClient, ClaudeAgentClient, query, pino } = await import("./installed-paseo.mjs");
const root = await mkdtemp(join(tmpdir(), "follow-agent-tools-"));
const home = join(root, "paseo"); const userHome = join(root, "user"); const packedDirectory = join(root, "plugin"); const cwd = join(root, "work");
await Promise.all([home, userHome, packedDirectory, cwd].map(path => mkdir(path, { recursive: true })));
const original = { ...process.env };
const [port, apiPort] = [await freePort(), await freePort()];
const url = `ws://127.0.0.1:${port}/ws`;
const pluginId = "follow-up";
const REAL = ["claude"];
const REPLY = "AGENT_TOOLS_SEEN";
const result = { requests: 0 };
let daemon, client, api;
onShutdown(async () => { await client?.close().catch(() => {}); await daemon?.stop().catch(() => {}); api?.close(); });

/** The fake Anthropic API: records every Messages request and answers one text block, streamed when asked. */
const requests = [];
api = createServer((req, res) => {
  let body = ""; req.on("data", d => { body += d; });
  req.on("end", () => {
    if (req.method !== "POST" || !req.url.startsWith("/v1/messages")) { res.writeHead(200, { "content-type": "application/json" }); return res.end("{}"); }
    let parsed = {}; try { parsed = JSON.parse(body); } catch {}
    if (req.url.startsWith("/v1/messages/count_tokens")) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ input_tokens: 10 })); }
    requests.push(parsed);
    const message = { id: `msg_fixture_${requests.length}`, type: "message", role: "assistant", model: parsed.model ?? "fixture", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } };
    if (!parsed.stream) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ...message, content: [{ type: "text", text: REPLY }], stop_reason: "end_turn" })); }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
    send("message_start", { message });
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: REPLY } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
    send("message_stop", {});
    res.end();
  });
});
await new Promise(ok => api.listen(apiPort, "127.0.0.1", ok));

const versions = agentVersions(() => result.paseo ?? null);
const mcpGuard = agentMcpGuard(join(root, "daemon.log"), versions);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, description, timeout = 120000) { const deadline = Date.now() + timeout; while (Date.now() < deadline) { mcpGuard(); if (await predicate()) return; await pause(100); } mcpGuard(); throw new Error(`Timed out: ${description}`); }

try {
  applyEnv(harnessEnv(root, { home: userHome, paseoHome: home, set: { PASEO_DAEMON_URL: url }, real: REAL }));
  result.paseo = (await exec("paseo", ["--version"], { timeout: 30000 })).stdout.trim();
  await writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, mcp: true, real: REAL, extra: { plugins: { [pluginId]: { source: "directory", path: packedDirectory, enabled: true } } } })));
  await mkdir(join(home, "plugin-data", pluginId), { recursive: true });
  await writeFile(join(home, "plugin-data", pluginId, "state.json"), JSON.stringify({ version: 1, enable_follow_every: false, migrations: ["follow-every-1"], workspaces: [] }));
  const packageInfo = JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { cwd: source, timeout: 60000, maxBuffer: 2 ** 22 })).stdout)[0];
  await exec("tar", ["-xzf", join(root, packageInfo.filename), "--strip-components=1", "-C", packedDirectory]);
  await linkRuntimeDeps(packedDirectory);
  // The claude CLI on a fixture key against the fake API: no login, no network. Every MCP tool inline (no tool search),
  // so the request itself lists what the CLI got.
  const claudeDir = join(userHome, ".claude");
  await mkdir(claudeDir, { recursive: true });
  const claudeEnvironment = { CLAUDE_CONFIG_DIR: claudeDir, CLAUDE_SECURESTORAGE_CONFIG_DIR: claudeDir, ANTHROPIC_BASE_URL: `http://127.0.0.1:${apiPort}`, ANTHROPIC_API_KEY: "sk-ant-fixture-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", ENABLE_TOOL_SEARCH: "false" };
  const logger = pino({ level: "warn" }, pino.destination(join(root, "daemon.log")));
  const providerConfig = harnessDaemonProviders({ builtinProviderIds: BUILTIN_PROVIDER_IDS, real: REAL, settings: { claude: { env: claudeEnvironment } } });
  const claude = new ClaudeAgentClient({ logger, runtimeSettings: providerConfig.agentProviderSettings.claude, queryFactory(input) {
    result.launchedWithPaseoMcp = !!input.options.mcpServers?.paseo;
    return query({ ...input, options: { ...input.options, settingSources: [], strictMcpConfig: true, hooks: undefined } });
  } });
  daemon = await createPaseoDaemon({ ...providerConfig, listen: `127.0.0.1:${port}`, paseoHome: home, daemonVersion: result.paseo, corsAllowedOrigins: [], hostnames: true, mcpEnabled: true, mcpInjectIntoAgents: true, browserToolsEnabled: false, relayEnabled: false, staticDir: root, mcpDebug: false, agentStoragePath: join(home, "agents"), agentClients: { claude }, providerCatalogRefreshTimeoutMs: PROVIDER_REFRESH_MS, metadataGeneration: { providers: [] }, pluginsEnabled: true, plugins: { [pluginId]: { source: "directory", path: packedDirectory, enabled: true } } }, logger);
  await daemon.start();
  client = new DaemonClient({ url, clientId: "follow-agent-tools-test", clientType: "cli", appVersion: result.paseo, reconnect: { enabled: false } });
  await client.connect(); await client.fetchAgents({ subscribe: {} });
  await client.refreshProvidersSnapshot();
  assertProviderStubsUnused(root);
  const installed = (await client.listPlugins()).find(p => p.id === pluginId);
  assert.equal(installed?.status, "running", JSON.stringify(installed));
  const workspace = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title: "Synthetic agent tools" });
  const agent = await client.createAgent({ provider: "claude", model: "haiku", modeId: "bypassPermissions", cwd, workspaceId: workspace.workspace.id, title: "Agent tools" });
  await client.sendMessage(agent.id, `Reply ${REPLY}.`);
  const attached = () => daemon.agentManager.getPluginTools(agent.id).filter(t => t.pluginId === pluginId).map(t => t.name);
  // The CLI lists its tools in the first full request; a side request (a title, a summary) may come first.
  const listed = () => requests.flatMap(r => (r.tools ?? []).map(t => t.name)).filter(n => typeof n === "string");
  await until(() => attached().length > 0 && listed().some(n => n.startsWith("mcp__paseo__")), "the claude CLI sends a request that lists Paseo's MCP tools");
  const want = attached().map(n => `mcp__paseo__${n}`);
  const missing = want.filter(n => !listed().includes(n));
  result.requests = requests.length; result.attached = want.length; result.listed = listed().filter(n => n.startsWith("mcp__paseo__")).length;
  assert.ok(result.launchedWithPaseoMcp, "the agent launches with Paseo's MCP");
  assert.ok(want.includes("mcp__paseo__follow_workspace_status"), `Follow-up attached its tools: ${JSON.stringify(want)}`);
  assert.deepEqual(missing, [], "the claude CLI lists every tool the daemon attached for Follow-up");
  await until(() => daemon.agentManager.getAgent(agent.id)?.lifecycle !== "running", "the turn ends");
  assertProviderStubsUnused(root);
  const { claude: claudeVersion } = versions();
  console.log(`PASS: a real claude ${claudeVersion} agent on Paseo ${result.paseo} lists all ${want.length} of Follow-up's tools (fake model API, no credentials).`);
} catch (error) {
  result.error = error.stack; process.exitCode = 1;
  console.error(`FAIL check-agent-tools: ${error.message}`);
  console.error(JSON.stringify({ requests: requests.length, toolsPerRequest: requests.map(r => (r.tools ?? []).length), root }));
} finally {
  await client?.close().catch(() => {}); await daemon?.stop().catch(() => {}); api.close();
  applyEnv(original);
  if (!result.error) await rm(root, { recursive: true, force: true });
  process.exit(process.exitCode ?? 0);
}
