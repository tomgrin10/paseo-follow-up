#!/usr/bin/env node
// A stand-in for Claude Code's stream-json control channel: `initialize`, then `mcp_call` on its one MCP server
// (fake-notes-mcp.mjs), and $EXTRA's ({name: "hang" | "variant" | "broken"}). OLD_CLAUDE: one without the call. A user message (a turn) is recorded in $CALLS as ["TURN"].
import { appendFileSync } from "node:fs";
import readline from "node:readline";
import { notesClient } from "./notes-client.mjs";
if (process.env.LAUNCH) appendFileSync(process.env.LAUNCH, JSON.stringify({ argv: process.argv.slice(2) }) + "\n");
const name = process.env.FAKE_SERVER ?? "orchard-notes";
const extra = JSON.parse(process.env.EXTRA ?? "{}");
const notes = await notesClient();
const reply = (id, response) => process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: id, response } }) + "\n");
const refuse = (id, error) => process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: id, error } }) + "\n");
readline.createInterface({ input: process.stdin }).on("line", async l => {
  const m = JSON.parse(l);
  if (m.type === "user") return appendFileSync(process.env.CALLS, '["TURN"]\n');
  const r = m.request;
  if (process.env.SILENT) return;
  if (r.subtype === "initialize") return reply(m.request_id, { capabilities: process.env.OLD_CLAUDE ? [] : ["mcp_call_result_not_for_model_v1"] });
  const odd = extra[r.tool?.split("__")[1]];
  if (odd === "hang") return;
  if (odd === "variant") return refuse(m.request_id, "unknown variant `x`, expected `y`");
  if (r.subtype === "mcp_call" && r.result_not_for_model === true && r.tool.startsWith(`mcp__${name}__`)) return reply(m.request_id, await notes.call(r.tool.slice(name.length + 7), r.arguments));
  refuse(m.request_id, `No such tool: ${r.tool}`);
}).on("close", () => { notes.close(); process.exit(0); });
