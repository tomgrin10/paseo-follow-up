import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_ENV, hookEnv } from "./support/hook-env";
import { LEGACY_ENV_PREFIX } from "../shared/legacy";

// hook-tests-start-from-a-clean-env (tests/support/hook-env.ts): a spawned agent hook or stdio bridge gets
// process.env minus every Follow-up and Paseo variable, then the test's own. Fictional data only.

const tests = join(import.meta.dirname);
const sources = [...readdirSync(tests).filter(n => n.endsWith(".ts")).map(n => join(tests, n)), ...readdirSync(join(tests, "support")).filter(n => n.endsWith(".ts")).map(n => join(tests, "support", n))].filter(f => f !== join(tests, "hook-env.test.ts")); // this file holds the guard's own fixtures

test("hook-env guard: no test spawns the agent hook or the bridge with process.env spread in", () => {
  const offenders: string[] = [];
  for (const file of sources) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (!/spawn(?:Sync)?\(/.test(line) || !/agent-hook\.mjs|mcp\.mjs|"hook"|"bridge"/.test(line)) return;
      if (/\.\.\.process\.env\b|env:\s*process\.env\b/.test(line)) offenders.push(`${file.slice(tests.length + 1)}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], `spawn the hook or bridge with env: hookEnv({...}) (tests/support/hook-env.ts), not process.env: ${offenders.join(", ")}`);
});

// The env can be built before the spawn (`const env = { ...process.env, ... }`, then `spawn(..., { env })`), where a
// spawn-line check can't see it. So a file that runs the hook or the bridge copies process.env nowhere: every child
// env in it, the hook's and the bridge's and any other process's, comes from hookEnv.
const RUNS_HOOK_OR_BRIDGE = /agent-hook\.mjs|mcp\.mjs|bridge\.mjs|mcpSource/;
const COPIES_PROCESS_ENV = /\.\.\.process\.env\b|[=:(,]\s*process\.env\s*[,;)}]|Object\.assign\(\s*\{\s*\},\s*process\.env\b/;

test("hook-env guard: a file that runs the hook or the bridge builds no env from process.env, in a variable or inline", () => {
  const offenders: string[] = [];
  for (const file of sources) {
    const text = readFileSync(file, "utf8");
    if (file.endsWith(join("support", "hook-env.ts")) || !/node:child_process/.test(text) || !RUNS_HOOK_OR_BRIDGE.test(text)) continue;
    text.split("\n").forEach((line, i) => { if (COPIES_PROCESS_ENV.test(line)) offenders.push(`${file.slice(tests.length + 1)}:${i + 1}`); });
  }
  assert.deepEqual(offenders, [], `build the child's env with hookEnv({...}) (tests/support/hook-env.ts), not a copy of process.env: ${offenders.join(", ")}`);
});

test("hook-env guard: every hook or bridge spawn passes an env, so none inherits the caller's", () => {
  const offenders: string[] = [];
  for (const file of sources) readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    if (/(?:spawn|spawnSync|execFile|execFileSync)\(\s*process\.execPath\s*,\s*\[[^\]]*(?:agent-hook\.mjs|mcp\.mjs|bridge)/.test(line) && !/\benv\b/.test(line)) offenders.push(`${file.slice(tests.length + 1)}:${i + 1}`);
  });
  assert.deepEqual(offenders, [], `pass env: hookEnv({...}) to: ${offenders.join(", ")}`);
});

test("hook-env guard: the rule catches an env built in a variable first", () => {
  const fixture = [`import { spawn } from "node:child_process";`, `const env = { ...process.env, PASEO_HOME: "/fixture" };`, `spawn(process.execPath, [resolve("server/mcp.mjs")], { env });`].join("\n");
  assert.ok(RUNS_HOOK_OR_BRIDGE.test(fixture));
  assert.deepEqual(fixture.split("\n").map(l => COPIES_PROCESS_ENV.test(l)), [false, true, false]);
  for (const copy of ["const env = { ...process.env };", "const env = Object.assign({}, process.env);", "run(bin, [], { env: process.env });"]) assert.ok(COPIES_PROCESS_ENV.test(copy), copy);
  for (const read of ["const path = process.env.PATH;", "env: hookEnv({ HOME: home })"]) assert.ok(!COPIES_PROCESS_ENV.test(read), read);
});

test("hookEnv drops an agent shell's Follow-up and Paseo variables and keeps the rest", () => {
  const set: Record<string, string> = { FOLLOW_UP_SYSTEM_PROMPT: "an agent's prompt", FOLLOW_UP_BACKGROUND_WORK: "1", FOLLOW_UP_HOOK_IMPORT: "1", PASEO_AGENT_ID: "agent-z9", PASEO_HOME: "/fixture/paseo", HOOK_ENV_KEEP: "kept" };
  set[`${LEGACY_ENV_PREFIX}BRIEF`] = "claude";
  const saved = Object.fromEntries(Object.keys(set).map(k => [k, process.env[k]]));
  Object.assign(process.env, set);
  try {
    const env = hookEnv({ PASEO_AGENT_ID: "a1", FOLLOW_UP_BRIEF: "claude" });
    assert.deepEqual(Object.keys(env).filter(k => AGENT_ENV.test(k)).sort(), ["FOLLOW_UP_BRIEF", "PASEO_AGENT_ID"]);
    assert.equal(env.PASEO_AGENT_ID, "a1");
    assert.equal(env.HOOK_ENV_KEEP, "kept");
    assert.equal(env.PATH, process.env.PATH);
  } finally { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
