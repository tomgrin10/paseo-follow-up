import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

/**
 * start-up-collects-before-the-first-tick (invariant 2): start-up runs one full collection once its state is loaded and
 * its one-time migrations are committed, before the queue and the first tick start. Without it, whether V8 began marking
 * during the load was chance: under CI's capped young generation start-up's promotions land at V8's first old-space
 * limit, and the cold starts split into two groups ~12 MB apart (2026-12-16/17: 231-240 against 243-255 on one runner,
 * scale-probe 50073747450), which made the same-runner round's peak pairs disagree (#965, #1010). With the collection
 * every start takes one path (228-238; scale-probe 50086757788), and the users' uncapped start peaked ~60 MB lower.
 */
test("start-up collects once before the first tick (start-up-collects-before-the-first-tick)", async () => {
  const source = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  const ready = source.slice(source.indexOf("const ready = (async () => {"));
  const end = ready.indexOf("})().catch(() => { loadError");
  assert.ok(end > 0, "the start-up block is found");
  const block = ready.slice(0, end);
  const batch = block.indexOf("await store.batch(async () => {"), collect = block.indexOf("compactHeap();"), queue = block.indexOf("queue.start();");
  assert.ok(batch >= 0 && collect >= 0 && queue >= 0, "start-up commits its migrations, collects, then starts the queue");
  assert.ok(batch < collect && collect < queue, "the collection runs after the migrations commit and before the queue and the first tick");
  // The first tick's own collection (it releases what the tick grew) stays.
  assert.match(source, /if \(!compacted\) \{ compacted = true; compactHeap\(\);/);
});
