import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { FIRST_CHECKS_PER_TICK, FIRST_CHECK_AFTER_MS, statusCheck, STATUS_SWEEP_MS } from "../server/status-check";
import { TICK_MS } from "../shared/poll";
import { clock, workspace } from "./fixtures";
import { rm, tempDir } from "./support/store-temp-dir";

test("the runtime self-check logs a contradiction once per change, with the workspace id", async t => {
  const dir = await tempDir(t, "follow-status-");
  const file = join(dir, "status-diagnostics.jsonl");
  let found = [{ id: "on-it-means-sent", detail: "Main agent is on it" }];
  const check = statusCheck(file, () => found);
  const w = workspace({ id: "wks_contradiction" });
  // Each tick that changes something hands over a new workspace object (the store's frozen state).
  await check(w, clock); await check({ ...w }, clock + 15_000);
  found = []; await check({ ...w }, clock + 30_000);
  found = [{ id: "sending-never-waits-on-you", detail: "sending with no batch" }]; await check({ ...w }, clock + 45_000);
  const lines = (await readFile(file, "utf8")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => [l.workspaceId, l.violations[0].id]), [["wks_contradiction", "on-it-means-sent"], ["wks_contradiction", "sending-never-waits-on-you"]]);
});

test("a consistent workspace writes nothing", async t => {
  const dir = await tempDir(t, "follow-status-");
  const file = join(dir, "status-diagnostics.jsonl");
  await statusCheck(file)(workspace(), clock);
  await assert.rejects(readFile(file, "utf8"));
});

test("a-tick-copies-the-state-at-most-once: an unchanged workspace with unchanged inputs isn't re-checked until the sweep", async t => {
  const dir = await tempDir(t, "follow-status-");
  let runs = 0;
  const check = statusCheck(join(dir, "status-diagnostics.jsonl"), () => { runs++; return []; });
  const w = workspace();
  await check(w, clock, "runtime-1"); await check(w, clock + 15_000, "runtime-1");
  assert.equal(runs, 1, "same object, same inputs: skipped");
  await check(w, clock + 30_000, "runtime-2");
  assert.equal(runs, 2, "an input outside the workspace (an agent row, via the runtime) changed: checked");
  await check({ ...w }, clock + 45_000, "runtime-2");
  assert.equal(runs, 3, "a new workspace object: checked");
  await check({ ...w }, clock + 45_000 + STATUS_SWEEP_MS, "runtime-2");
  assert.equal(runs, 4);
  const same = { ...w }; await check(same, clock + 50_000 + STATUS_SWEEP_MS, "runtime-2"); await check(same, clock + 50_000 + 2 * STATUS_SWEEP_MS, "runtime-2");
  assert.equal(runs, 6, "the sweep re-checks an unchanged workspace (clock-based invariants)");
});

test("the-first-self-check-waits-out-start-up: none in start-up, then a few per tick until every workspace is checked", async t => {
  const dir = await tempDir(t, "follow-status-");
  const ran: string[] = [];
  const check = statusCheck(join(dir, "status-diagnostics.jsonl"), w => { ran.push(w.id); return []; }, clock);
  // None of these ever changes again: the same objects and inputs every tick, as the engine hands them over.
  const fleet = Array.from({ length: 140 }, (_, i) => workspace({ id: `w${i}` }));
  const ids = new Set(fleet.map(w => w.id));
  let now = clock;
  const tick = async () => { ran.length = 0; check.keep(ids); for (const w of fleet) await check(w, now, "runtime"); now += TICK_MS; return [...ran]; };
  while (now < clock + FIRST_CHECK_AFTER_MS) assert.deepEqual(await tick(), [], "nothing is checked during start-up");
  const seen: string[] = [];
  for (let i = 0; i < Math.ceil(fleet.length / FIRST_CHECKS_PER_TICK); i++) {
    const first = (await tick()).filter(id => !seen.includes(id));
    assert.ok(first.length <= FIRST_CHECKS_PER_TICK, `${first.length} first checks in one tick`);
    // A nudge's pass between two ticks shares the tick's room.
    seen.push(...first); ran.length = 0;
    for (const w of fleet) await check(w, now - TICK_MS, "runtime");
    assert.deepEqual(ran, [], "a nudge adds no first check to a tick that used its room");
  }
  assert.deepEqual([...seen].sort(), [...ids].sort(), "every workspace was checked, each first check once");
  // Checked once, a workspace is back to today's rule: any change is checked at once, however many change together.
  ran.length = 0; check.keep(ids);
  for (const w of fleet) await check({ ...w }, now, "runtime");
  assert.equal(ran.length, fleet.length);
});

test("the-first-self-check-waits-out-start-up: a workspace that changes every tick can't keep the others waiting, and a clock that steps back doesn't either", async t => {
  const dir = await tempDir(t, "follow-status-");
  const ran = new Set<string>();
  const check = statusCheck(join(dir, "status-diagnostics.jsonl"), w => { ran.add(w.id); return []; }, clock);
  const fleet = Array.from({ length: FIRST_CHECKS_PER_TICK * 3 }, (_, i) => workspace({ id: `w${i}` }));
  const ids = new Set(fleet.map(w => w.id));
  for (let i = 0; i < 3; i++) { check.keep(ids); for (const [n, w] of fleet.entries()) await check(n < FIRST_CHECKS_PER_TICK ? { ...w } : w, clock - 3_600_000 + i * TICK_MS); }
  assert.deepEqual([...ran].sort(), [...ids].sort());
});

test("the-first-self-check-waits-out-start-up: the worker tells the check when it started", async () => {
  assert.match(await readFile(new URL("../index.server.ts", import.meta.url), "utf8"), /engine\.statusCheck = statusCheck\([^\n]*, undefined, startedAt\);/);
});
