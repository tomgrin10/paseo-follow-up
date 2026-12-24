import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { TOOLS_MISSING_LINE } from "../shared/agent-text.mjs";
import { fakeServer, hangingHost, HUNG_TOOLS } from "./support/hanging-host";
import { hookEnv } from "./support/hook-env";
import { shipped } from "./support/shipped";
import { stopSaid } from "./support/stop-said";
import { tempDir } from "./support/store-temp-dir";

/**
 * Invariant 1378, a-check-works-without-the-tools. 2026-12-24: a Codex agent was asked by the turn-end check to call
 * follow_sync_workspace, searched for it and gave up. Codex waits 30 s for a session's tool server and then leaves it
 * out for that whole session, telling nobody, so Follow-up's record said the session had its tools. Invented names only.
 */
// First: the server reads its data folder's place at import.
const host = await hangingHost(); after(() => host.close());
const { turnEndCheck } = await import("../server/turn-end");
const { sessionToolsPath } = await import("../server/session-tools");
const items = [{ type: "user_message", text: "Fix the export, please." }, { type: "tool_call", name: "edit", callId: "c1" }];
const BRIDGE = /node "\$FOLLOW_UP_CLI" call <tool>/;

test("the turn-end message names the bridge until a Follow-up tool worked in the session", () => {
  const said = (unproven: boolean) => turnEndCheck({ provider: "opencode", entry: { role: "main", workspaceId: "w1" }, items, startedAt: 1, syncedAt: null, needsYouAt: null, nudge: true, receipt: {}, now: 9, tools: null, unproven }).text!;
  assert.match(said(true), /follow_sync_workspace/); assert.match(said(true), BRIDGE); assert.ok(said(true).includes(TOOLS_MISSING_LINE));
  assert.doesNotMatch(said(false), BRIDGE);
});

test("the Stop hook does too, and says nothing extra when nothing is asked", async t => {
  const directory = join(await tempDir(t, "check-bridge-"), "plugin-data/follow-up"); await mkdir(join(directory, "hook-state"), { recursive: true });
  for (const file of ["agent-hook.mjs", "mcp.mjs"]) await writeFile(join(directory, file), shipped(file));
  await writeFile(join(directory, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 60_000, clientEntry: "/fixture/client.js" }));
  await writeFile(join(directory, "scopes.json"), JSON.stringify({ agents: { a1: { role: "main", workspaceId: "w1" } } }));
  await writeFile(join(directory, "brief.json"), JSON.stringify({ enable_inbox: false, enable_brief_nudge: false, pending: [] }));
  const byRole = { main: ["sync_workspace"] };
  const fire = (event: object) => new Promise<string>((ok, bad) => {
    const child = spawn(process.execPath, [join(directory, "agent-hook.mjs")], { env: hookEnv({ FOLLOW_UP_HOOK_IMPORT: "", PASEO_AGENT_ID: "a1", FOLLOW_UP_RECOVERY: "", FOLLOW_UP_BRIEF: "", FOLLOW_UP_TOOLS: "native", FOLLOW_UP_PROVIDER: "codex", FOLLOW_UP_ROOT: "1" }), stdio: ["pipe", "pipe", "ignore"] });
    let out = ""; child.stdout.on("data", c => out += c); child.once("error", bad); child.once("exit", () => ok(out.trim()));
    child.stdin.end(JSON.stringify({ session_id: "s1", turn_id: "t1", ...event }));
  });
  const stop = async (record: object) => {
    await writeFile(join(directory, "hook-state", "tools-a1.json"), JSON.stringify(record));
    await fire({ hook_event_name: "UserPromptSubmit", prompt: "Fix the export." });
    await fire({ hook_event_name: "PostToolUse", tool_name: "apply_patch", tool_input: { command: "x" } });
    const out = await fire({ hook_event_name: "Stop", last_assistant_message: "Done." });
    return out ? stopSaid(JSON.parse(out)) ?? "" : "";
  };
  const unproven = await stop({ byRole, proven: false });
  assert.match(unproven, /follow_sync_workspace/); assert.match(unproven, BRIDGE);
  const proven = await stop({ byRole });
  assert.match(proven, /follow_sync_workspace/); assert.doesNotMatch(proven, BRIDGE);
  await writeFile(join(directory, "hook-state", "sync-a1.json"), JSON.stringify({ workspaceId: "w1", at: Date.now() + 60_000 }));
  assert.equal(await stop({ byRole, proven: false }), "", "synced already");
});

test("the real worker: a session's tools are unproven from its open until one is called, and again after a reopen", { timeout: 60_000 }, async t => {
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const { default: contribute } = await import("../index.server");
  const { server } = fakeServer(); const before = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>();
  Object.assign(server, { before: (name: string, run: never) => { before.set(name, run); return () => undefined; } });
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const self = { id: "agent-example", workspaceId: "ws-example", provider: "example-acp", labels: {} };
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent: self }) }) } };
  // FOLLOW_UP_CLI is what a tracked agent's session is opened with: without it there is no bridge to name.
  const open = async (env: object) => await before.get("agent.session_open")!({ request: { agentId: self.id, workspaceId: self.workspaceId, provider: self.provider, cwd: host.root, title: "Example", labels: {}, purpose: "interactive", reason: "create", env, mcpServers: {}, tools: [], capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true } } }, { paseo }) as { tools: AgentToolDefinition[] };
  const proven = async () => (JSON.parse(await readFile(join(host.directory, sessionToolsPath(self.id)), "utf8")) as { proven?: boolean }).proven;
  const bridge = { FOLLOW_UP_CLI: "/fixture/mcp.mjs" };
  const opened = await open(bridge);
  assert.equal(await proven(), false);
  await opened.tools.find(x => x.name === "follow_find_action")!.execute({ query: "merge" } as never, { agent: self } as never);
  assert.equal(await proven(), undefined, "a call reached the worker, so the session has its tools");
  await open(bridge); assert.equal(await proven(), false, "a reopened session starts its tool server again");
  await open({}); assert.equal(await proven(), undefined, "no bridge to name");
});
