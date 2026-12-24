#!/usr/bin/env node
// An invented MCP server over stdio with an odd shape: notes need a space's id, which only another read tool gives.
// BIG: the spaces come with that many characters of description.
// SHAPE=renamed: the notes tool has a new name and one more required input (what a server's update looks like).
import readline from "node:readline";
import { appendFileSync, readFileSync } from "node:fs";
const shape = () => { try { return readFileSync(process.env.SHAPE_FILE, "utf8").trim(); } catch { return process.env.SHAPE ?? ""; } };
const read = { readOnlyHint: true };
const tools = () => [
  { name: "list_spaces", description: "The spaces you can read.", inputSchema: { type: "object", properties: {} }, annotations: read },
  shape() === "renamed"
    ? { name: "search_notes", description: "Notes in one space that changed after a time.", inputSchema: { type: "object", properties: { filter: { type: "object", description: "{spaceId, changedAfter}: the space's id and an ISO time" }, order: { type: "string", enum: ["newest", "oldest"] } }, required: ["filter", "order"] }, annotations: read }
    : { name: "find_notes", description: "Notes in one space that changed after a time.", inputSchema: { type: "object", properties: { spaceId: { type: "string", description: "The space's id" }, changedAfter: { type: "string", description: "ISO time" } }, required: ["spaceId"] }, annotations: read },
  { name: "tidy_notes", description: "Tidies a space.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: false } },
];
const NOTES = { notes: [{ title: "Confirm the pear delivery slot", waitingOn: "you", due: new Date(Number(process.env.NOW_MS ?? Date.now()) + 86_400_000).toISOString().slice(0, 10), url: "https://notes.example.com/n/pear-slot" }, { title: "Crate labels are printed", waitingOn: null }] };
const call = (name, a) => {
  if (!tools().some(t => t.name === name)) return null;
  if (name === "list_spaces") return { spaces: [{ id: "sp-orchard-771", name: "Orchard" }, { id: "sp-cellar-204", name: "Cellar" }], ...(process.env.BIG ? { about: "pear ".repeat(process.env.BIG / 5) } : {}) };
  const f = name === "search_notes" ? a.filter ?? {} : a;
  if (name === "search_notes" && !["newest", "oldest"].includes(a.order)) return null;
  return f.spaceId === "sp-orchard-771" ? NOTES : f.spaceId === "sp-cellar-204" ? { notes: [] } : null;
};
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
readline.createInterface({ input: process.stdin }).on("line", line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1" } } });
  else if (m.method === "tools/list") send({ id: m.id, result: { tools: tools() } });
  else if (m.method === "tools/call") {
    if (process.env.CALLS) appendFileSync(process.env.CALLS, JSON.stringify([m.params.name, m.params.arguments ?? {}]) + "\n");
    const r = call(m.params.name, m.params.arguments ?? {});
    send({ id: m.id, result: r ? { content: [{ type: "text", text: JSON.stringify(r) }] } : { isError: true, content: [{ type: "text", text: "Unknown space or tool" }] } });
  } else if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: "method not found" } });
});
