import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, testStore } from "./support/store-temp-dir";
import { AgentReader, claudeJsonPath, SourceToolsStore } from "../server/source-hosts";
import { SourceDirectory } from "../server/source-tools";
import { AiJobs } from "../server/ai-jobs";

// #980: a user-scoped Claude Code server (kept in Claude Code's own `.claude.json`, passed to a reader turn with
// --mcp-config) loads on the agent reader's FIRST turn, and a server kept with no tools gets another listing on the
// developer's explicit action. Every server, tool and path here is invented.

const SERVER = "example-chat";
const LIST = `Checking MCP server health…\n\n${SERVER}: https://mcp.example.com/chat (HTTP) - ✔ Connected`;

/**
 * A fake `claude` like the real one under `--setting-sources ""`: a user-scoped server loads only when the turn passes
 * it with --mcp-config. A listing turn lists its tools only then; otherwise ToolSearch finds nothing.
 */
async function fakeClaude(dir: string): Promise<{ command: string; runs: () => Promise<string[][]> }> {
  const log = join(dir, "runs.jsonl");
  const script = `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
let input = ""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + "\\n");
  const at = argv.indexOf("--mcp-config");
  const passed = at >= 0 ? Object.keys(JSON.parse(argv[at + 1]).mcpServers || {}) : [];
  const out = []; const emit = o => out.push(JSON.stringify(o));
  const loaded = passed.includes(${JSON.stringify(SERVER)}) ? ["mcp__${SERVER.replace(/-/g, "-")}__search_channels"] : [];
  const reply = { tools: loaded.map(name => ({ name, description: "search channels", inputs: [{ name: "keywords", type: "string", required: false }] })) };
  emit({ type: "assistant", message: { content: [{ type: "tool_use", id: "t0", name: "ToolSearch", input: {} }] } });
  emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t0", content: [] }] }, tool_use_result: { matches: loaded } });
  emit({ type: "result", subtype: "success", result: JSON.stringify(reply), total_cost_usd: 0.001, usage: { input_tokens: 5, output_tokens: 20 } });
  process.stdout.write(out.join("\\n") + "\\n");
});
`;
  const command = join(dir, "claude");
  await writeFile(command, script); await chmod(command, 0o755);
  return { command, runs: async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l)) };
}

async function host(t: test.TestContext, o: { claudeJson?: string; configDir?: string } = {}) {
  const dir = await tempDir(t, "user-scope-");
  const fake = await fakeClaude(dir);
  const enoent = () => Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
  const run = async (command: string, args: string[]) => {
    if (command === fake.command && args[0] === "mcp") return LIST;
    throw enoent();
  };
  const store = testStore(SourceToolsStore, dir);
  const reader = new AgentReader({ jobs: new AiJobs(), store, run, claude: fake.command, claudeConfigDir: o.configDir ?? join(dir, "claude-config"), ...(o.claudeJson ? { claudeJson: o.claudeJson } : {}),
    harnesses: async () => new Set(["claude"]), role: async () => ({ provider: "claude", model: "haiku" }), wanted: async () => new Set([SERVER]), gatherMs: 5 });
  const tools = new SourceDirectory(run);
  tools.useAgent(reader);
  return { dir, fake, reader, tools, store };
}

/** Points CLAUDE_CONFIG_DIR / HOME at a temp folder for one test. */
function env(t: test.TestContext, vars: Record<string, string | undefined>) {
  const before = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  t.after(() => { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
}

const userScoped = (dir: string) => writeFile(join(dir, ".claude.json"), JSON.stringify({ numStartups: 1, mcpServers: { [SERVER]: { type: "http", url: "https://mcp.example.com/chat" } } }));

test("claudeJsonPath: $CLAUDE_CONFIG_DIR/.claude.json when set, else ~/.claude.json beside ~/.claude, never inside it", () => {
  assert.equal(claudeJsonPath({ CLAUDE_CONFIG_DIR: "/example/cfg" }, "/example/home"), join("/example/cfg", ".claude.json"));
  assert.equal(claudeJsonPath({}, "/example/home"), join("/example/home", ".claude.json"));
  assert.equal(claudeJsonPath({ CLAUDE_CONFIG_DIR: "  " }, "/example/home"), join("/example/home", ".claude.json"));
});

test("#980: with no claudeJson given, the FIRST reader turn passes the user-scoped server from ~/.claude.json, so its tools are listed", async t => {
  const home = await tempDir(t, "user-scope-home-");
  await userScoped(home);
  env(t, { HOME: home, CLAUDE_CONFIG_DIR: undefined });
  const h = await host(t);
  await h.tools.discover("always", { list: "all" });
  const [first] = await h.fake.runs();
  assert.ok(first.includes("--mcp-config"), "the first turn passes the user-scoped server");
  assert.deepEqual(Object.keys(JSON.parse(first[first.indexOf("--mcp-config") + 1]).mcpServers), [SERVER]);
  assert.deepEqual((await h.store.read()).servers[SERVER]?.tools.map(x => x.name), ["search_channels"]);
});

test("#980: with CLAUDE_CONFIG_DIR set, the first turn reads $CLAUDE_CONFIG_DIR/.claude.json", async t => {
  const cfg = await tempDir(t, "user-scope-cfg-");
  const home = await tempDir(t, "user-scope-home-");
  await userScoped(cfg);
  env(t, { HOME: home, CLAUDE_CONFIG_DIR: cfg });
  const h = await host(t);
  await h.tools.discover("always", { list: "all" });
  const [first] = await h.fake.runs();
  assert.ok(first.includes("--mcp-config"));
});

test("#980: a server kept with no tools is listed again on the developer's explicit action (setup's test, Check sources again), never in the background", async t => {
  const dir = await tempDir(t, "user-scope-json-");
  await userScoped(dir);
  const h = await host(t, { claudeJson: join(dir, ".claude.json") });
  // An earlier turn that never loaded the server left it with no tools.
  await h.store.mutate(f => { f.servers[SERVER] = { at: new Date().toISOString(), tools: [] }; });
  // The morning's background check doesn't spend on it.
  await h.tools.discover("always", { list: "wanted" });
  assert.equal(h.reader.turns, 0);
  // Setup's Test of that server: one listing turn, and its tools are kept.
  await h.reader.listServers([SERVER], "developer");
  assert.equal(h.reader.turns, 1);
  assert.deepEqual((await h.store.read()).servers[SERVER]?.tools.map(x => x.name), ["search_channels"]);
  // Listed with tools now: another Test doesn't list it again.
  await h.reader.listServers([SERVER], "developer");
  assert.equal(h.reader.turns, 1);
  // Check sources again lists a server kept empty again too.
  await h.store.mutate(f => { f.servers[SERVER] = { at: new Date().toISOString(), tools: [] }; });
  await h.tools.discover("always", { list: "all" });
  assert.equal(h.reader.turns, 2);
  assert.equal((await h.store.read()).servers[SERVER]?.tools.length, 1);
});

test("#980: a reader's claude config folder never holds .claude.json: the default path is not inside it", async t => {
  // The old fallback read <CLAUDE_CONFIG_DIR or ~/.claude>/.claude.json; with no CLAUDE_CONFIG_DIR that's
  // ~/.claude/.claude.json, a file Claude Code never writes. A decoy there must not be read.
  const home = await tempDir(t, "user-scope-home-");
  await mkdir(join(home, ".claude"), { recursive: true });
  await userScoped(join(home, ".claude"));
  env(t, { HOME: home, CLAUDE_CONFIG_DIR: undefined });
  // As in the worker: Claude Code's config folder is ~/.claude.
  const h = await host(t, { configDir: join(home, ".claude") });
  await h.tools.discover("always", { list: "all" });
  const [first] = await h.fake.runs();
  assert.ok(!first.includes("--mcp-config"), "~/.claude/.claude.json isn't Claude Code's file");
});
