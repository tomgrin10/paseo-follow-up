#!/usr/bin/env node
// A stand-in for Pi: it loads the extension Follow-up passes with -e for real, gives it the calls Pi's extensions get,
// and runs one prompt with the extension's own model. Its one MCP server is fake-notes-mcp.mjs, and $EXTRA's
// ({name: "hang" | "variant" | "broken"}; a broken one never connects). Like Pi, it waits for every
// $MORE names more tools of its server, which say nothing about what they do. As Pi 1.0.4 and 1.11.0 do, it shortens a
// long tool name, says whose each tool is, and cuts a long text for the model, with the whole of it in a temp file.
// server before a tool that reaches "all", and it ends by itself, once nothing it started is left to wait for.
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notesClient } from "./notes-client.mjs";
const argv = process.argv.slice(2);
const name = process.env.FAKE_SERVER ?? "orchard-notes";
if (argv[0] === "--version") { console.log(process.env.VERSION_FILE ? readFileSync(process.env.VERSION_FILE, "utf8") : "1.11.0"); process.exit(0); }
if (argv.join(" ") === "mcp list --json") { console.log(JSON.stringify({ servers: [{ name, enabled: true, state: "connected" }], errors: [] })); process.exit(0); }
// Stuck while it starts.
if (process.env.SILENT) await new Promise(() => setInterval(() => {}, 1e6));
if (process.env.LAUNCH) appendFileSync(process.env.LAUNCH, JSON.stringify({ argv, project: JSON.parse(readFileSync(join(process.cwd(), ".pi", "mcp.json"), "utf8")) }) + "\n");
const file = argv.findLast((a, i) => argv[i - 1] === "-e");
// Pi gives extensions its own pi-ai; here the event stream only has to keep what is pushed.
const shim = file.replace(/\.ts$/, ".mjs");
writeFileSync(shim, readFileSync(file, "utf8").replace(/^import .* from "@earendil-works\/pi-ai";$/m, "const createAssistantMessageEventStream = () => { const all = []; return { all, push: e => all.push(e), end: () => {} }; };"));
const notes = await notesClient();
const flat = s => s.replace(/[^A-Za-z0-9_]/g, "_");
const named = (server, t) => { const n = flat(`mcp__${server}__${t}`); return n.length <= 64 ? n : `${n.slice(0, 55)}_${createHash("sha256").update(`${server}\0${t}`).digest("hex").slice(0, 8)}`; };
const space = s => ({ name: `mcp__${s.replace(/-/g, "_")}` });
/** What Pi gives the tool that called: the model's text, cut, and beside it the server's own result. */
const forModel = async r => {
  const { _meta, ...whole } = r, text = r.content.map(c => c.text).join("\n");
  if (Buffer.byteLength(text) <= 20 << 10) return { content: r.content, structuredContent: whole };
  const file = join(tmpdir(), `pi-mcp-${randomBytes(8).toString("hex")}.txt`);
  writeFileSync(file, text, { mode: 0o600, flag: "wx" });
  if (process.env.LAUNCH) appendFileSync(process.env.LAUNCH, JSON.stringify({ file }) + "\n");
  return { content: [{ type: "text", text: `Warning: truncated output\n\n${text.slice(0, 10 << 10)}…${text.slice(-(10 << 10))}\n\n[Full output: ${file} (read it with offset/limit)]` }], structuredContent: whole };
};
const tools = [...await notes.tools(), ...JSON.parse(process.env.MORE ?? "[]").map(n => ({ name: n, description: "", inputSchema: { type: "object", properties: {} } }))].map(t => ({ name: named(name, t.name), namespace: space(name), real: t.name, description: t.description, parameters: t.inputSchema, annotations: t.annotations }));
const extra = JSON.parse(process.env.EXTRA ?? "{}");
for (const [s, mode] of Object.entries(extra)) if (mode !== "broken") tools.push({ name: named(s, "list_spaces"), namespace: space(s), mode, description: "", parameters: { type: "object", properties: {} } });
let provider, tool;
(await import(shim)).default({ registerProvider: (id, p) => { provider = { id, ...p }; }, registerTool: t => { tool = t; }, getAllTools: () => tools });
const model = argv[argv.indexOf("--model") + 1];
if (model !== `${provider.id}/${provider.models[0].id}`) appendFileSync(process.env.CALLS, '["TURN"]\n');
const say = async () => { const s = provider.streamSimple({ api: provider.api, provider: provider.id, id: "script" }); await new Promise(r => setImmediate(r)); return s.all.at(-1).message; };
const first = await say();
const asked = first.content.find(c => c.type === "toolCall");
if (asked?.name !== tool.name || argv[argv.indexOf("--tools") + 1] !== tool.name) process.exit(3);
if (tool.reachesTools?.({}) === "all" && Object.values(extra).includes("broken")) await new Promise(r => setTimeout(r, 60_000));
await tool.execute(asked.id, asked.arguments, undefined, undefined, { executeTool: async (n, args) => { const t = tools.find(t => t.name === n); if (t.mode === "hang") return new Promise(() => {}); if (t.mode === "variant") throw new Error("unknown variant `x`, expected `y`"); const r = await notes.call(tools.find(t => t.name === n).real, args); return { isError: r.isError === true, result: await forModel(r) }; } });
if ((await say()).content.some(c => c.type === "toolCall")) process.exit(4);
notes.close();
