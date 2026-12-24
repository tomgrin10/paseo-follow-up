import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { until } from "./support/until";

/**
 * only-the-lock-holder-names-the-instance. 2026-12-24: a second worker started on a live Follow-up folder. It never got
 * the lock, but it had already written its own id to tools-instance.json, so running agents were told their tools were
 * gone. The real worker runs here on a folder another process holds, then gets the lock as in a reload.
 */
type Before = (input: { request: Record<string, unknown> }, context: { paseo: unknown }) => Promise<{ env: Record<string, string> }>;

test("a second worker leaves the instance file alone until it has the lock, and opens no session before", { timeout: 60_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  // Only the lock matters here: the outside CLIs and Paseo fail at once instead of holding start-up for their time limits.
  process.env.PASEO_DAEMON_URL = "ws://127.0.0.1:9/ws";
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const file = join(host.directory, "tools-instance.json"); const live = '{"instance":"live"}'; await writeFile(file, live);
  // The lock counts only for a live Paseo plugin process, known by its script's name (server/store.ts workerOwner).
  const script = join(host.root, "plugin-process.js"); await writeFile(script, 'process.stdout.write("up"); setInterval(() => {}, 60_000);');
  const holder = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "ignore"] }); t.after(() => { holder.kill("SIGKILL"); });
  await once(holder.stdout, "data"); await writeFile(join(host.directory, "worker.lock"), `${holder.pid}:live`);

  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(); const befores = new Map<string, Before>();
  (server as { before: unknown }).before = (name: string, handler: Before) => { befores.set(name, handler); return () => undefined; };
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const instance = async (path: string) => (JSON.parse(await readFile(path, "utf8")) as { instance: string }).instance;
  const opening = befores.get("agent.session_open")!({ request: { agentId: "agent-new", workspaceId: "ws-new", provider: "claude", purpose: "interactive", cwd: host.root, title: "New work", labels: {}, env: {}, tools: [], mcpServers: {} } }, { paseo: { agents: { ref: () => ({ refresh: async () => ({ agent: { id: "agent-new", workspaceId: "ws-new", provider: "claude", labels: {} } }) }) } } });
  let opened = false; void opening.then(() => { opened = true; }, () => { opened = true; });
  const get = handlers.get("follow.get") as Registered; const ask = async () => await get.run(await get.input.parseAsync({ workspaceId: "ws-new" }), { paseo: {} }) as { error?: string | null };
  await until(async () => /previous Follow-up worker/.test((await Promise.race([ask(), new Promise<{ error?: string }>(r => setImmediate(() => r({})))])).error ?? ""), "the second worker waits for the lock");
  assert.equal(await readFile(file, "utf8"), live, "the lock's holder keeps its id");
  assert.equal(opened, false, "a session opened now waits: its tools are recorded under an id the file has");

  holder.kill("SIGKILL"); await once(holder, "exit");
  assert.equal((await opening).env.FOLLOW_UP_TOOLS, "native", "it attached its tools");
  assert.notEqual(await instance(file), "live", "this worker's id, once it has the lock");
  assert.equal(await instance(join(host.directory, "hook-state", "native-agent-new.json")), await instance(file), "the session counts as attached");
});
