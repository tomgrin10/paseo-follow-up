import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AgentHooks } from "../server/agent-hooks";
import { NO_SESSION } from "../server/session-mcp";
import { fileTempDir } from "./support/store-temp-dir";
import { hookEnv } from "./support/hook-env";
import { workspace } from "./fixtures";

/**
 * a-hook-acts-only-for-the-agents-own-session (invariant 315.2). An agent that runs `codex exec` or `claude -p` itself
 * passes its environment on, PASEO_AGENT_ID included, so the child's hooks ran as the agent: Follow-up's text went into
 * the child's prompt, and the Stop hook turned its answer into an empty one. Fictional data throughout.
 */
const OWN = "own-session", CHILD = "child-session";
const codexFields = { turn_id: "turn-1", transcript_path: "/fixture/sessions/rollout-2026-12-24-child.jsonl" };

async function host() {
  const root = fileTempDir("nested-cli-"), directory = join(root, "plugin-data/follow-up"); await mkdir(directory, { recursive: true });
  const hooks = new AgentHooks(directory, "/fixture/a.js", [join(root, "claude/settings.json"), join(root, "codex/hooks.json")]);
  await hooks.start();
  const w = workspace({ enable_tracking: true, enable_auto_sends: false });
  await writeFile(join(directory, "state.json"), JSON.stringify({ version: 1, workspaces: [w] }));
  const run = (env: Record<string, string | undefined>, event: object) => new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [join(directory, "agent-hook.mjs")], { env: hookEnv({ PASEO_AGENT_ID: w.mainAgentId!, FOLLOW_UP_DATA_DIR: directory, CODEX_THREAD_ID: undefined, CLAUDE_CODE_SESSION_ID: undefined, CLAUDE_ENV_FILE: undefined, ...env }), stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", c => { out += c; }); child.stderr.on("data", c => { err += c; });
    child.once("exit", code => code === 0 ? resolve(out) : reject(new Error(err)));
    child.stdin.end(JSON.stringify(event));
  });
  /** A whole turn that changed something: what the session hears at its start, on its prompt and at its end. */
  const turn = async (env: Record<string, string | undefined>, session: string, extra: object = {}) => {
    const say = (hook_event_name: string, more: object = {}) => run(env, { session_id: session, hook_event_name, ...extra, ...more });
    const started = await say("SessionStart", { source: "startup" }), prompted = await say("UserPromptSubmit", { prompt: "Review the harbour map" });
    await say("PostToolUse", { tool_name: "Edit", tool_input: { file_path: "map.txt" } });
    return { started, prompted, stopped: await say("Stop", { stop_hook_active: false, last_assistant_message: "The map is right." }) };
  };
  return { root, directory, turn, run, state: async () => (await readdir(join(directory, "hook-state")).catch(() => [])).sort(), stop: () => hooks.stop() };
}
const heard = (t: { started: string; prompted: string; stopped: string }) => [!!(t.started + t.prompted), !!t.stopped];

const AGENTS: [string, Record<string, string | undefined>, object][] = [
  ["Claude Code", { FOLLOW_UP_PROVIDER: "claude", FOLLOW_UP_SESSION: "", CODEX_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: OWN }, {}],
  ["Codex", { FOLLOW_UP_PROVIDER: "codex", FOLLOW_UP_SESSION: "", CODEX_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: "" }, codexFields],
  ["a provider Follow-up doesn't know, running Claude Code", { FOLLOW_UP_PROVIDER: "my-agent", FOLLOW_UP_SESSION: "", CODEX_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: OWN }, {}],
  ["an agent opened before the update, on a daemon started in a Codex shell", { FOLLOW_UP_PROVIDER: "claude", CODEX_THREAD_ID: "someone-s-shell", CLAUDE_CODE_SESSION_ID: OWN }, {}],
];
for (const [name, env, extra] of AGENTS) test(`the agent's own session is served: ${name}`, async () => {
  const h = await host();
  assert.deepEqual(heard(await h.turn(env, OWN, extra)), [true, true]);
  await h.stop();
});

const CHILDREN: [string, Record<string, string | undefined>, object][] = [
  ["Claude Code runs claude -p", { FOLLOW_UP_PROVIDER: "claude", FOLLOW_UP_SESSION: OWN, CODEX_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: CHILD }, {}],
  ["Claude Code runs codex exec", { FOLLOW_UP_PROVIDER: "claude", FOLLOW_UP_SESSION: "", CODEX_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: OWN }, codexFields],
  ["Codex runs codex exec", { FOLLOW_UP_PROVIDER: "codex", FOLLOW_UP_SESSION: "", CODEX_THREAD_ID: OWN, CLAUDE_CODE_SESSION_ID: "" }, codexFields],
  ["Codex runs claude -p", { FOLLOW_UP_PROVIDER: "codex", FOLLOW_UP_SESSION: "", CODEX_THREAD_ID: OWN, CLAUDE_CODE_SESSION_ID: CHILD }, {}],
  ["Pi runs codex exec", { FOLLOW_UP_PROVIDER: "pi", FOLLOW_UP_SESSION: "", CODEX_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: "" }, codexFields],
  ["OpenCode runs claude -p", { FOLLOW_UP_PROVIDER: "opencode", FOLLOW_UP_SESSION: "", CODEX_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: CHILD }, {}],
];
for (const [name, env, extra] of CHILDREN) test(`a model CLI the agent runs hears nothing and leaves nothing: ${name}`, async () => {
  const h = await host(), before = await h.state();
  assert.deepEqual(await h.turn(env, CHILD, extra), { started: "", prompted: "", stopped: "" });
  assert.deepEqual(await h.state(), before);
  await h.stop();
});

test("Claude Code's own session names itself to the commands it runs, again after a /clear; a child never does", async () => {
  const h = await host(), file = join(h.root, "session-env.sh"); await writeFile(file, "export HARBOUR=north");
  const own = { FOLLOW_UP_PROVIDER: "claude", FOLLOW_UP_SESSION: "", CLAUDE_ENV_FILE: file };
  const start = (env: object, session_id: string) => h.run({ ...own, CLAUDE_CODE_SESSION_ID: session_id, ...env }, { session_id, hook_event_name: "SessionStart", source: "startup" });
  await start({}, OWN); await start({}, "own-after-clear");
  await start({ FOLLOW_UP_SESSION: "own-after-clear" }, CHILD);
  await start({}, "odd; id");
  assert.equal(await readFile(file, "utf8"), "export HARBOUR=north\nexport FOLLOW_UP_SESSION=own-session\n\nexport FOLLOW_UP_SESSION=own-after-clear\n");
  await h.stop();
});

test("every agent launch starts with no enclosing session, whatever shell the daemon was started in", async () => {
  const server = await readFile(join(import.meta.dirname, "..", "index.server.ts"), "utf8");
  assert.ok(server.includes("FOLLOW_UP_DATA_DIR: directory, ...NO_SESSION"), "withTools stamps the launch env");
  assert.deepEqual(NO_SESSION, { FOLLOW_UP_SESSION: "", CODEX_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: "" });
});
