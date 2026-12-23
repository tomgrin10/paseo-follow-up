#!/usr/bin/env node
// A stand-in for Pi: it loads the extension Follow-up passes with -e for real, gives it the calls Pi's extensions get,
// and runs one prompt with the extension's own model. Its one MCP server is fake-notes-mcp.mjs, and $EXTRA's
// ({name: "hang" | "variant" | "broken"}; a broken one never connects). Like Pi, it waits for every
// server before a tool that reaches "all", and it ends by itself, once nothing it started is left to wait for.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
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
const tools = (await notes.tools()).map(t => ({ name: `mcp__${flat(name)}__${flat(t.name)}`, real: t.name, description: t.description, parameters: t.inputSchema, annotations: t.annotations }));
const extra = JSON.parse(process.env.EXTRA ?? "{}");
for (const [s, mode] of Object.entries(extra)) if (mode !== "broken") tools.push({ name: `mcp__${flat(s)}__list_spaces`, mode, description: "", parameters: { type: "object", properties: {} } });
let provider, tool;
(await import(shim)).default({ registerProvider: (id, p) => { provider = { id, ...p }; }, registerTool: t => { tool = t; }, getAllTools: () => tools });
const model = argv[argv.indexOf("--model") + 1];
if (model !== `${provider.id}/${provider.models[0].id}`) appendFileSync(process.env.CALLS, '["TURN"]\n');
const say = async () => { const s = provider.streamSimple({ api: provider.api, provider: provider.id, id: "script" }); await new Promise(r => setImmediate(r)); return s.all.at(-1).message; };
const first = await say();
const asked = first.content.find(c => c.type === "toolCall");
if (asked?.name !== tool.name || argv[argv.indexOf("--tools") + 1] !== tool.name) process.exit(3);
if (tool.reachesTools?.({}) === "all" && Object.values(extra).includes("broken")) await new Promise(r => setTimeout(r, 60_000));
await tool.execute(asked.id, asked.arguments, undefined, undefined, { executeTool: async (n, args) => { const t = tools.find(t => t.name === n); if (t.mode === "hang") return new Promise(() => {}); if (t.mode === "variant") throw new Error("unknown variant `x`, expected `y`"); const r = await notes.call(tools.find(t => t.name === n).real, args); return { isError: r.isError === true, result: r }; } });
if ((await say()).content.some(c => c.type === "toolCall")) process.exit(4);
notes.close();
