#!/usr/bin/env node
// A stand-in for `codex app-server`'s reads: its one MCP server is fake-notes-mcp.mjs, spoken to over stdio as Codex does.
// More servers in $EXTRA ({name: "broken" | "hang" | "variant" | "linger" | "flood" | "helper" | "helper-stays"}) act as a real Codex shows them. $PLUGIN: one that
// comes from a plugin, so it isn't in Codex's config and half an entry for it is refused, as 0.162 and 0.174 do.
// Any request to start a turn is recorded in $CALLS as ["TURN"], so a test sees a model would have run.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import readline from "node:readline";
import { notesClient } from "./notes-client.mjs";
if (process.argv.includes("--version")) { console.log("codex-cli 0.174.0 (stand-in)"); process.exit(0); }
const name = process.env.FAKE_SERVER ?? "orchard-notes";
if (process.argv.slice(2).join(" ") === "mcp list --json") { console.log(JSON.stringify([{ name, enabled: true, auth_status: "unsupported" }])); process.exit(0); }
// What a job's no-tools check asks first (server/codex-tools.ts): the features, the models, and a request that offers none.
if (process.argv[2] === "features") { console.log("shell_tool   stable   true"); process.exit(0); }
if (process.argv[2] === "debug") { console.log(JSON.stringify({ models: [{ slug: "stand-in" }] })); process.exit(0); }
const checking = process.argv[2] === "exec" && /base_url="?(http:[^",}]+\/v1)/.exec(process.argv.join("\n"))?.[1];
if (checking) { await (await fetch(`${checking}/responses`, { method: "POST", body: JSON.stringify({ model: "stand-in", input: [], tools: [] }) })).text(); process.exit(0); }
// `codex exec`: the model, scripted. It knows only the prompt: it asks for the spaces, then names the notes read.
if (process.argv[2] === "exec") {
  let prompt = ""; for await (const c of process.stdin) prompt += c;
  const id = /"id":"(sp-[a-z]+-\d+)"/.exec(prompt)?.[1], since = /Changes since: (\S+)/.exec(prompt)?.[1];
  const input = { spaceId: id, changedAfter: since };
  const reply = !/^You plan read-only lookups/.test(prompt) ? { items: [{ title: "Confirm the pear delivery slot", why: "It waits on you", url: "https://notes.example.com/n/pear-slot", due: /"due":"([\d-]+)"/.exec(prompt)?.[1] ?? null }] }
    : !id ? { look: [{ tool: "list_spaces", args: {} }] }
    : { reads: [prompt.includes("- search_notes:") ? { tool: "search_notes", args: { filter: input, order: "newest" } } : { tool: "find_notes", args: input }], says: "Notes in your Orchard space that changed" };
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(reply) } }));
  process.exit(0);
}
if (process.env.LAUNCH) appendFileSync(process.env.LAUNCH, JSON.stringify({ argv: process.argv.slice(2) }) + "\n");
if (process.argv[2] !== "app-server") { console.error("stand-in: only app-server"); process.exit(2); }
const extra = JSON.parse(process.env.EXTRA ?? "{}");
// A server that ignores its input closing, in a process group of its own: only Codex ending it stops it.
const lingering = Object.values(extra).includes("linger") ? spawn(process.execPath, ["-e", "process.stdin.on('close', () => {}); setInterval(() => {}, 1e6)"], { detached: true, stdio: ["pipe", "ignore", "ignore"] }) : null;
if (lingering && process.env.LAUNCH) appendFileSync(process.env.LAUNCH, JSON.stringify({ pid: lingering.pid }) + "\n");
// A helper in Codex's own process group that ignores being asked to stop. With "helper-stays" Codex itself ends only on SIGTERM.
const helper = Object.values(extra).find(x => x.startsWith?.("helper"));
if (helper) appendFileSync(process.env.LAUNCH, JSON.stringify({ pid: spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1e6)"], { stdio: "ignore" }).pid }) + "\n");
if (helper === "helper-stays") setInterval(() => {}, 1e6);
const notes = await notesClient();
let replaced = false, flood = null;
const send = m => process.stdout.write(JSON.stringify(m) + "\n");
readline.createInterface({ input: process.stdin }).on("line", async l => {
  const m = JSON.parse(l); const p = m.params ?? {};
  if (m.id === undefined) return;
  if (m.method === "initialize" && process.env.SILENT) return;
  if (m.method === "initialize") return send({ id: m.id, result: { userAgent: "stand-in" } });
  if (process.env.OLD_CODEX && m.method.startsWith("mcpServer")) return send({ id: m.id, error: { code: -32600, message: `unknown variant \`${m.method}\`` } });
  if (m.method === "mcpServerStatus/list" && extra[p.serverName] === "hang") return;
  if (m.method === "mcpServerStatus/list" && extra[p.serverName]) return send({ id: m.id, result: { data: [{ name: p.serverName, serverInfo: null, tools: {}, toolsError: "MCP startup failed: handshaking with MCP server failed" }], nextCursor: null } });
  if (m.method === "mcpServerStatus/list") { const t = [...await notes.tools()]; if (process.env.OWN_PREFIX) t.push({ ...t[0], name: `${name}__list_spaces` }); return send({ id: m.id, result: { data: [{ name, tools: Object.fromEntries(t.map(x => [x.name, x])), authStatus: "unsupported" }], nextCursor: null } }); }
  if (m.method === "thread/start" && process.env.LAUNCH) appendFileSync(process.env.LAUNCH, JSON.stringify({ thread: p }) + "\n");
  const keys = Object.keys(p.config ?? {}), entry = p.config?.[`mcp_servers.${process.env.PLUGIN}`];
  // A nested table replaces the servers given on Codex's command line; a dot in a server's name splits its key.
  if (m.method === "thread/start" && p.config?.mcp_servers) replaced = true;
  if (m.method === "thread/start" && (keys.some(k => k.split(".").length > 2) || process.env.REFUSE_OFF && keys.length || entry && !entry.command && !entry.url)) return send({ id: m.id, error: { code: -32600, message: `failed to load configuration: invalid transport\nin \`mcp_servers.${process.env.PLUGIN}\`` } });
  if (m.method === "thread/start") return send({ id: m.id, result: { thread: { id: "thread-1" } } });
  if (m.method === "mcpServer/tool/call" && replaced) return send({ id: m.id, error: { code: -32603, message: `unknown MCP server '${p.server}'` } });
  if (m.method === "mcpServer/tool/call" && extra[p.server] === "hang") return;
  // More than a run may hold, sent only once another call has its reply.
  if (m.method === "mcpServer/tool/call" && extra[p.server] === "flood") { flood = () => process.stdout.write("x".repeat(33 << 20)); return; }
  if (m.method === "mcpServer/tool/call" && extra[p.server] === "variant") return send({ id: m.id, error: { code: -32601, message: "unknown variant `x`, expected `y`" } });
  if (m.method === "mcpServer/tool/call") { send({ id: m.id, result: await notes.call(p.tool, p.arguments) }); return flood?.(); }
  if (m.method === "turn/start" && process.env.CALLS) appendFileSync(process.env.CALLS, '["TURN"]\n');
  send({ id: m.id, error: { code: -32601, message: "method not found" } });
}).on("close", () => { if (helper === "helper-stays") return; notes.close(); if (lingering) lingering.kill(); process.exit(0); });
