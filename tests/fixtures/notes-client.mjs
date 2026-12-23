// Speaks to fake-notes-mcp.mjs over stdio as an agent CLI does; the stand-in CLIs share it.
import { spawn } from "node:child_process";
import readline from "node:readline";

export async function notesClient() {
  const server = spawn(process.execPath, [new URL("./fake-notes-mcp.mjs", import.meta.url).pathname], { stdio: ["pipe", "pipe", "inherit"] });
  let n = 0; const waiting = new Map();
  readline.createInterface({ input: server.stdout }).on("line", l => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  const mcp = (method, params) => new Promise(r => { const id = ++n; waiting.set(id, r); server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
  return { tools: async () => (await mcp("tools/list", {})).result.tools, call: async (name, args) => (await mcp("tools/call", { name, arguments: args })).result, close: () => server.kill() };
}
