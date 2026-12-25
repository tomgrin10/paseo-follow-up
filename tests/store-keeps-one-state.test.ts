import { testStore, tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { compactHeap } from "../server/memory";
import { workspaceSchema } from "../shared/model";
import { Store } from "../server/store";
import { pr, workspace } from "./fixtures";

/**
 * the-saved-state-is-not-kept. The store tells the state state.json holds by identity, and kept that whole state for it.
 * A tick that only refreshed read timestamps isn't written for minutes, so until then the worker held two full states:
 * 2.8 MB at 140 workspaces (2026-12-24). Beside it, what that identity is for: when and what is written stays the same.
 */
const IDS = ["a", "b", "c"];
async function saved(t: TestContext) {
  const dir = await tempDir(t, "follow-one-state-");
  const store = testStore(Store, dir, 20, 60_000); store.log = () => undefined; store.retryMs = () => 10;
  await store.mutate(s => { s.workspaces.push(...IDS.map(id => workspace({ id, prs: [pr()] }))); });
  await store.flush();
  return { store, path: join(dir, "state.json"), writes: store.writes };
}
/** A tick that found nothing new: every workspace's read time moves, nothing else. */
const refresh = (store: Store, at = "2026-01-01T10:05:00Z") => store.mutate(s => { for (const w of s.workspaces) w.prs[0].snapshot!.observedAt = at; });
/** Weak references only, made in a call of their own, so nothing here keeps the state. */
const weakly = async (store: Store) => { const s = await store.snapshot(); return [s, ...s.workspaces].map(o => new WeakRef<object>(o)); };
const collected = (refs: WeakRef<object>[]) => until(() => { compactHeap(); return refs.every(r => !r.deref()); }, "the state before the refresh is collected");

test("after a refresh of every workspace the state before it is let go, though nothing is written yet", async t => {
  const { store, path, writes } = await saved(t);
  const before = await weakly(store);
  await refresh(store);
  await collected(before);
  assert.equal(store.writes, writes, "the read times are still waiting to be written");
  await store.close(1000);
  assert.match(await readFile(path, "utf8"), /2026-01-01T10:05:00Z/, "and closing writes them");
});

test("an unchanged state is neither validated nor written again", async t => {
  const { store, writes } = await saved(t);
  const validate = t.mock.method(store as unknown as { validate(state: unknown): unknown }, "validate");
  compactHeap(); await store.flush(); await store.flush();
  assert.deepEqual([validate.mock.callCount(), store.writes], [0, writes]);
});

test("a write that failed is tried again, also once the state before it is gone", async t => {
  const { store, path, writes } = await saved(t);
  await unlink(path); await mkdir(path); // nothing can be renamed over a folder
  const before = await weakly(store);
  await store.mutate(s => { for (const w of s.workspaces) w.goal = "Changed for real"; });
  await until(() => store.attempts >= 2, "the write fails, and its retry");
  await collected(before);
  assert.equal(store.writes, writes);
  await rmdir(path);
  await until(() => store.writes === writes + 1, "written once it can be");
  assert.equal((JSON.parse(await readFile(path, "utf8")) as { workspaces: { goal: string }[] }).workspaces.filter(w => w.goal === "Changed for real").length, IDS.length);
  await until(() => store.attempts === 0, "and the trouble is over");
});

test("only a changed workspace is validated again, at its commit and never at the save", async t => {
  const { store, writes } = await saved(t);
  await refresh(store); compactHeap();
  const parse = t.mock.method(workspaceSchema, "parse");
  await store.mutateWorkspace("b", w => { w.goal = "Changed for real"; });
  await store.flush();
  assert.deepEqual([parse.mock.calls.map(c => (c.arguments[0] as { id: string }).id), store.writes], [["b"], writes + 1]);
});
