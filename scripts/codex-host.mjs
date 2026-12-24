import * as fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { harnessLogin } from "./harness-agents.mjs";

/**
 * A host with Codex and Pi and no Claude Code, each with one invented MCP server whose notes need a space's id first
 * (the `codex-host` trait). Pi is always the tests' stand-in, its version read from `pi-version`. By default Codex is the tests' stand-in, which also plays the model. FOLLOW_SHOTS_REAL_CODEX=1
 * runs the real Codex on the harness-only login (never a live one) against the same invented server.
 */
export async function writeCodexHost({ bin, home, now }) {
  const fixtures = resolve(import.meta.dirname, "..", "tests", "fixtures");
  const env = { SHAPE_FILE: join(home, "notes-shape"), CALLS: join(home, "notes-calls.jsonl"), NOW_MS: String(now) };
  await fs.writeFile(env.SHAPE_FILE, ""); await fs.writeFile(env.CALLS, "");
  const q = v => `'${String(v).replace(/'/g, "'\\''")}'`;
  let body;
  if (process.env.FOLLOW_SHOTS_REAL_CODEX) {
    const real = execFileSync("sh", ["-c", "command -v codex"], { encoding: "utf8" }).trim();
    const set = (k, v) => `-c ${q(`mcp_servers.orchard-notes.${k}=${v}`)}`;
    const server = [set("command", JSON.stringify(process.execPath)), set("args", JSON.stringify([join(fixtures, "fake-notes-mcp.mjs")])), set("env", `{${Object.entries(env).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(",")}}`)].join(" ");
    // The login's own config is never written: the server is this run's only, and only where Codex lists or reads it.
    body = `export CODEX_HOME=${q(harnessLogin("codex"))}\ncase "$1" in app-server|mcp) exec ${q(real)} ${server} "$@";; esac\nexec ${q(real)} "$@"`;
  } else body = `${Object.entries(env).map(([k, v]) => `export ${k}=${q(v)}`).join("\n")}\nexec ${q(process.execPath)} ${q(join(fixtures, "fake-codex-app-server.mjs"))} "$@"`;
  await fs.writeFile(join(bin, "codex"), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  const pi = { ...env, FAKE_SERVER: "cellar-notes", VERSION_FILE: join(home, "pi-version") };
  await fs.writeFile(pi.VERSION_FILE, "1.11.0");
  await fs.writeFile(join(bin, "pi"), `#!/bin/sh\n${Object.entries(pi).map(([k, v]) => `export ${k}=${q(v)}`).join("\n")}\nexec ${q(process.execPath)} ${q(join(fixtures, "fake-pi.mjs"))} "$@"\n`, { mode: 0o700 });
  // No Claude Code answers here.
  await fs.writeFile(join(bin, "claude"), "#!/bin/sh\nexit 127\n", { mode: 0o700 });
}
