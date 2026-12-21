import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { Store, developerWrite } from "../server/store";
import { workspace } from "./fixtures";

// Invariant a-developer-write-never-waits-on-a-tick. 2026-12-21 audit (Tom: "I want follow-up to feel snappy, not
// stuck"): a click's write made during an engine tick (store.batch) was applied in memory but held, so onChanged (the
// feed push every surface waits on) ran only when the tick ended or MAX_HOLD_MS (10 s) later; and every write's reply
// waited for onChanged's scopes.json write.
const turn = () => new Promise(r => setImmediate(r));
const deferred = () => { let open!: () => void; const p = new Promise<void>(r => { open = r; }); return { p, open }; };

async function seeded(t: Parameters<typeof tempDir>[0]) {
  const store = testStore(Store, await tempDir(t, "follow-lane-"), 20, 60_000);
  await store.mutate(s => { s.workspaces.push(workspace()); });
  return store;
}

test("a-developer-write-never-waits-on-a-tick: a click's write during a tick reaches onChanged before the tick ends", async t => {
  const store = await seeded(t);
  const seen: string[] = [];
  store.onChanged = async s => { seen.push(s.workspaces[0].goal ?? ""); };
  const tick = deferred(); const inTick = deferred();
  const running = store.batch(async () => { await store.mutateWorkspace("workspace", w => { w.goal = "tick"; }); inTick.open(); await tick.p; });
  await inTick.p;
  await developerWrite(() => store.mutateWorkspace("workspace", w => { w.goal = "click"; }));
  assert.ok(seen.includes("click"), `the click's change was pushed while the tick ran (onChanged saw ${JSON.stringify(seen)})`);
  tick.open(); await running;
  await store.close(1000);
});

test("a-developer-write-never-waits-on-a-tick: the reply comes once the write is applied, not after the fan-out", { timeout: 10_000 }, async t => {
  const store = await seeded(t);
  const fanOut = deferred();
  let calls = 0;
  store.onChanged = async () => { calls++; await fanOut.p; };
  const reply = developerWrite(() => store.mutate(s => { s.workspaces[0].goal = "click"; return "ok"; }));
  // The fan-out stays held for the whole check: a reply that waited on it would never come (the test's timeout).
  assert.equal(await reply, "ok", "the click's reply does not wait on onChanged");
  assert.equal(calls, 1, "the fan-out still runs");
  assert.equal((await store.read()).workspaces[0].goal, "click", "and the change is there for the next read");
  fanOut.open();
  await store.close(1000);
});

test("a-developer-write-never-waits-on-a-tick: ticks keep their one commit, and a tick a click starts is not a click", async t => {
  const store = await seeded(t);
  let calls = 0;
  store.onChanged = async () => { calls++; };
  // A tick a handler starts (engine.nudge) runs under the click's context, yet its writes are the tick's: held.
  await developerWrite(() => store.batch(async () => {
    for (const g of ["a", "b", "c"]) await store.mutateWorkspace("workspace", w => { w.goal = g; });
    assert.equal(calls, 0, "a tick's writes stay held until it ends");
  }));
  assert.equal(calls, 1, "and commit once");
  // Without the lane (an agent, the engine), the old contract holds: the reply follows onChanged.
  const order: string[] = [];
  store.onChanged = async () => { await turn(); order.push("changed"); };
  await store.mutateWorkspace("workspace", w => { w.goal = "agent"; }); order.push("reply");
  assert.deepEqual(order, ["changed", "reply"]);
  await store.close(1000);
});
