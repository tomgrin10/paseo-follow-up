import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { open, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Store } from "../server/store";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { FIXTURE, sample } from "./support/sample-input";
import { seed } from "./support/seed";
import { tempDir, testStore } from "./support/store-temp-dir";
import { until } from "./support/until";

/**
 * nothing-from-before-the-lock-is-kept. A new worker waits for the previous one's lock (invariant 37), and that one saves
 * once more as it stops. 2026-12-24: calls answered during the wait read state.json, the store kept what they read, and
 * the new worker's first write put that older state back, without the previous worker's last save.
 */
const migrations = async (dir: string) => (JSON.parse(await readFile(join(dir, "state.json"), "utf8")) as { migrations?: string[] }).migrations ?? [];
const add = (store: Store, name: string) => store.mutate(s => { s.migrations = [...s.migrations ?? [], name]; });
async function saved(t: TestContext) {
  const dir = await tempDir(t, "follow-before-lock-");
  await writeFile(join(dir, "state.json"), JSON.stringify({ version: 1, workspaces: [], migrations: ["one"] }));
  return { dir, old: testStore(Store, dir), next: testStore(Store, dir, 20) };
}

for (const early of [false, true]) test(`the previous worker's last save is kept, ${early ? "also when the state was read before the lock" : "with nothing read before the lock"}`, async t => {
  const { dir, old, next } = await saved(t);
  if (early) await next.snapshot();
  await add(old, "last-save");
  const release = await next.lock();
  await add(next, "new-worker"); await next.flush(); await release();
  assert.deepEqual(await migrations(dir), ["one", "last-save", "new-worker"]);
});

test("until its lock a store answers from the file as it is, keeps nothing and refuses a change", async t => {
  const { dir, old, next } = await saved(t);
  next.awaitLock();
  const parses = t.mock.method(next as unknown as { parsed(): Promise<unknown> }, "parsed");
  await Promise.all([next.snapshot(), next.snapshot(), next.read()]);
  assert.deepEqual((await next.snapshot()).migrations, ["one"]);
  assert.equal(parses.mock.callCount(), 1, "one parse per save, however many calls ask");
  await add(old, "last-save");
  assert.deepEqual((await next.snapshot()).migrations, ["one", "last-save"], "read again");
  assert.equal(next.peek(), null);
  await assert.rejects(add(next, "early"), /waiting for its previous worker to exit; nothing was saved/);
  await next.flush(); assert.deepEqual(await migrations(dir), ["one", "last-save"]);
  const release = await next.lock(); await add(next, "new-worker"); await next.flush(); await release();
  assert.deepEqual(await migrations(dir), ["one", "last-save", "new-worker"]);
});

test("a read that began before the lock and lands after it isn't kept", async t => {
  const dir = await tempDir(t, "follow-before-lock-"), path = join(dir, "state.json"), next = testStore(Store, dir, 20);
  const state = (...names: string[]) => JSON.stringify({ version: 1, workspaces: [], migrations: names });
  // A pipe holds the read open: its text is the older state, and it ends only once the lock is taken.
  execFileSync("mkfifo", [path]); next.awaitLock();
  const early = next.snapshot(); const pipe = await open(path, "w"); // opens once the store reads it
  await pipe.write(state("one"));
  await writeFile(`${path}.new`, state("one", "last-save")); await rename(`${path}.new`, path);
  const release = await next.lock(); await pipe.close(); await early;
  assert.deepEqual((await next.snapshot()).migrations, ["one", "last-save"]);
  await release();
});

test("a change accepted before the store was told of a lock is saved, not dropped", async t => {
  const { dir, next } = await saved(t);
  await add(next, "accepted"); const later = add(next, "accepted-too");
  const release = await next.lock(); await later;
  assert.deepEqual((await next.snapshot()).migrations, ["one", "accepted", "accepted-too"]);
  assert.deepEqual(await migrations(dir), ["one", "accepted", "accepted-too"]);
  await release();
});

/** A live previous worker that keeps the lock until the test ends it. */
async function holds(t: TestContext, dir: string) {
  const holder = spawn(process.execPath, [join(import.meta.dirname, "fixtures/plugin-process.mjs"), join(dir, "worker.lock"), "120000"], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { if (holder.exitCode === null) holder.kill("SIGKILL"); });
  await once(holder.stdout!, "data"); return holder;
}
const timers = (store: Store) => { const s = store as unknown as Record<string, unknown>; return ["timer", "volatileTimer", "holdTimer", "retryTimer"].filter(k => s[k]); };

for (const end of ["stopped while it waits", "refused the lock"]) test(`a store ${end}: no write and no timer is left`, async t => {
  const { dir, next } = await saved(t); const before = await readFile(join(dir, "state.json"), "utf8");
  next.awaitLock();
  if (end === "refused the lock") { await writeFile(join(dir, "worker.lock"), "nobody"); await assert.rejects(next.lock(), /invalid owner/); }
  else { await holds(t, dir); await assert.rejects(next.lock({ onWait: () => { void next.close(); } }), /stopping/); }
  await next.snapshot(); await assert.rejects(add(next, "late"), /nothing was saved/); await next.close();
  assert.deepEqual([timers(next), next.writes, await readFile(join(dir, "state.json"), "utf8")], [[], 0, before]);
});

test("the real worker: calls answered while the previous worker holds the lock don't cost its last save", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n"); // only the lock is slow here
  await seed(host.directory);
  const holder = await holds(t, host.directory);
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer();
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const call = async (name: string, input?: unknown) => { const h = handlers.get(name) as Registered; return h.run(await h.input.parseAsync(input ?? sample(h.input)), { paseo: {} }); };
  const listed = async () => (await Promise.race([call("follow.list", {}), new Promise<null>(r => setTimeout(() => r(null), 100))]) as { error?: string | null } | null)?.error ?? null;
  await until(async () => /Waiting/.test(await listed() ?? ""), "the worker waits for the lock", 60_000);
  const changes = t.mock.method(Store.prototype, "mutate"); // an agent's call marks its workspace in use
  const reads = t.mock.method(Store.prototype as unknown as { load(): Promise<unknown> }, "load");
  for (const name of ["follow.log", "follow.created-items", "follow.usage-stats"]) void call(name).catch(() => undefined); // some answer only once the lock is held
  await until(() => reads.mock.callCount() > 0, "a call that reads the state during the wait", 30_000);
  // Answered without waiting once GitHub is known to be off (no gh here), and then the call counts as use.
  await until(async () => { await call("follow.wait-for-checks", { agentId: FIXTURE.agentId }).catch(() => undefined); return changes.mock.callCount() > 0; }, "a call that changes the state during the wait", 30_000);
  for (const { result } of changes.mock.calls) await assert.rejects(result as Promise<unknown>, /nothing was saved/);
  await add(testStore(Store, host.directory), "last-save");
  const exited = once(holder, "exit"); holder.kill("SIGKILL"); await exited;
  await until(async () => !/Waiting/.test((await call("follow.list", {}) as { error?: string | null }).error ?? ""), "the new worker started", 30_000);
  await stop();
  const names = await migrations(host.directory);
  assert.ok(names.length > 1, "the new worker saved its own changes");
  assert.ok(names.includes("last-save"), "and the previous worker's last save is still there");
});
