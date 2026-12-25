import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CLOCK_AGAIN_MS, CLOCK_CHECK_MS, CLOCK_RETRY_MS, clockReport, onDomUse, onForeground } from "../client/clock-report";
import { DeviceZoneStore } from "../server/device-zone";
import { slowFsync } from "./support/slow-disk";
import { tempDir, testStore } from "./support/store-temp-dir";
import { until } from "./support/until";

// the-clock-comes-from-real-use (invariant 885.1): a browser that merely opens the app never sets the developer's clock.

/** A page's events, a clock and timers that move only when the test says so. */
function device(zone = "Europe/Lisbon") {
  const listeners: { type: string; fn: (e: { isTrusted?: boolean }) => void; options: { capture?: boolean; passive?: boolean } }[] = [];
  const timers = new Map<number, { at: number; fn: () => void }>(); let ids = 0;
  const d = {
    zone: zone as string | undefined, now: 1_000_000, reads: 0, sent: [] as string[], listeners, timers,
    reply: (async () => ({ ok: true })) as () => Promise<{ ok: boolean }>,
    page: {
      addEventListener: (type: string, fn: never, options: never) => { listeners.push({ type, fn, options }); },
      removeEventListener: (type: string, fn: never) => { const i = listeners.findIndex(l => l.type === type && l.fn === fn); if (i >= 0) listeners.splice(i, 1); },
    },
    fire(type: string, isTrusted = true) { for (const l of [...listeners]) if (l.type === type) l.fn({ isTrusted }); },
    /** Runs every timer due within `ms`, and what their promises do next. */
    async pass(ms = 0) {
      const end = d.now + ms;
      for (;;) {
        await new Promise(r => setImmediate(r));
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]); d.now = Math.max(d.now, due[1].at); due[1].fn();
      }
      d.now = end;
    },
  };
  const report = clockReport({
    zone: () => { d.reads++; return d.zone; }, send: z => { d.sent.push(z); return d.reply(); }, now: () => d.now,
    setTimeout: (fn, ms) => { timers.set(++ids, { at: d.now + ms, fn }); return ids; }, clearTimeout: id => { timers.delete(id as number); },
  });
  const off = onDomUse(report.use, d.page as never);
  return Object.assign(d, { report, stop: () => { off(); report.stop(); } });
}

test("the-clock-comes-from-real-use: opening the app reports nothing; the first press or key does", async () => {
  for (const type of ["pointerdown", "keydown"]) {
    const d = device();
    await d.pass(3_600_000);
    assert.deepEqual(d.sent, [], "open and untouched for an hour");
    assert.equal(d.reads, 0);
    d.fire(type);
    assert.deepEqual(d.sent, [], "never inside the press itself");
    await d.pass();
    assert.deepEqual(d.sent, ["Europe/Lisbon"], type);
  }
});

test("the-clock-comes-from-real-use: events a page's script made don't count", async () => {
  const d = device();
  d.fire("pointerdown", false); d.fire("keydown", false); await d.pass(CLOCK_CHECK_MS);
  assert.deepEqual(d.sent, []);
});

test("the-clock-comes-from-real-use: an unchanged zone is sent once within the hour; a changed one with the next press", async () => {
  const d = device();
  d.fire("keydown"); await d.pass();
  for (let i = 0; i < 50; i++) { d.fire("pointerdown"); await d.pass(CLOCK_CHECK_MS); }
  assert.deepEqual(d.sent, ["Europe/Lisbon"]);
  d.zone = "Asia/Tokyo"; await d.pass(CLOCK_CHECK_MS);
  assert.equal(d.sent.length, 1, "a change alone, with nobody there, sends nothing");
  d.fire("keydown"); await d.pass();
  assert.deepEqual(d.sent, ["Europe/Lisbon", "Asia/Tokyo"]);
});

test("the-clock-comes-from-real-use: the device in use wins within the hour, though its own zone never changed", async () => {
  let worker = "";
  const a = device("Europe/Lisbon"), b = device("UTC");
  for (const d of [a, b]) d.reply = async () => { worker = d.sent.at(-1)!; return { ok: true }; };
  a.fire("keydown"); await a.pass(); assert.equal(worker, "Europe/Lisbon");
  b.fire("pointerdown"); await b.pass(); assert.equal(worker, "UTC", "a check that clicks on a UTC server");
  await a.pass(CLOCK_AGAIN_MS); assert.equal(worker, "UTC", "nobody at A yet");
  await a.pass(1); a.fire("keydown"); await a.pass();
  assert.equal(worker, "Europe/Lisbon");
  await a.pass(CLOCK_CHECK_MS); a.fire("keydown"); await a.pass();
  assert.equal(a.sent.length, 2, "then quiet for another hour");
});

test("the-clock-comes-from-real-use: typing reads the clock's zone at most once per CLOCK_CHECK_MS", async () => {
  const d = device();
  d.fire("keydown"); await d.pass();
  const reads = d.reads;
  for (let i = 0; i < 200; i++) d.fire("keydown");
  await d.pass();
  assert.equal(d.reads, reads); assert.equal(d.timers.size, 0);
});

test("the-clock-comes-from-real-use: a failed report retries on one timer however often the developer presses, and a later press starts over", async () => {
  const d = device(); d.reply = async () => { throw new Error("offline"); };
  d.fire("keydown"); await d.pass();
  for (const [i, ms] of CLOCK_RETRY_MS.entries()) {
    assert.equal(d.sent.length, i + 1);
    for (let n = 0; n < 20; n++) d.fire("pointerdown");
    assert.equal(d.timers.size, 1, "one retry waits, no more");
    await d.pass(ms);
  }
  assert.equal(d.sent.length, CLOCK_RETRY_MS.length + 1); assert.equal(d.timers.size, 0, "then it gives up");
  d.reply = async () => ({ ok: true });
  await d.pass(CLOCK_CHECK_MS); d.fire("keydown"); await d.pass();
  assert.equal(d.sent.length, CLOCK_RETRY_MS.length + 2, "the next press reports");
  await d.pass(CLOCK_CHECK_MS); d.fire("keydown"); await d.pass();
  assert.equal(d.sent.length, CLOCK_RETRY_MS.length + 2, "accepted now");
});

test("the-clock-comes-from-real-use: a retry sends the zone the device is in by then; a refused name isn't repeated", async () => {
  const d = device(); d.reply = async () => { throw new Error("offline"); };
  d.fire("keydown"); await d.pass(); d.zone = "Asia/Tokyo"; d.reply = async () => ({ ok: false });
  await d.pass(CLOCK_RETRY_MS[0]);
  assert.deepEqual(d.sent, ["Europe/Lisbon", "Asia/Tokyo"]);
  await d.pass(CLOCK_CHECK_MS); d.fire("keydown"); await d.pass();
  assert.equal(d.sent.length, 2, "the worker doesn't know that name; the same answer would come back");
  await d.pass(2 * CLOCK_AGAIN_MS); d.fire("keydown"); await d.pass();
  assert.equal(d.sent.length, 2, "not an hour later either");
});

test("the-clock-comes-from-real-use: the listeners are passive and seen first, and stop takes them and the retry away", async () => {
  const d = device(); d.reply = async () => { throw new Error("offline"); };
  assert.deepEqual(d.listeners.map(l => [l.type, l.options.passive, l.options.capture]), [["pointerdown", true, true], ["keydown", true, true]]);
  d.fire("keydown"); await d.pass(); assert.equal(d.timers.size, 1);
  d.stop();
  assert.equal(d.listeners.length, 0); assert.equal(d.timers.size, 0);
  d.report.use(); await d.pass(3_600_000);
  assert.equal(d.sent.length, 1);
});

test("the-clock-comes-from-real-use: the phone app counts being in front: at open, not from the background, and again after a flight", async () => {
  const d = device(); d.stop();
  let visible = false; let changed = () => {}, painted = () => {}; let off = false, unpainted = false;
  const sent: string[] = [];
  const clock = clockReport({ zone: () => d.zone, send: async z => { sent.push(z); return { ok: true }; }, now: () => d.now, setTimeout: fn => { setImmediate(fn); return 0; }, clearTimeout: () => undefined });
  const tick = () => d.pass().then(() => d.pass());
  const stop = onForeground(clock.use, () => visible, f => { changed = f; return () => { off = true; }; }, f => { painted = f; return () => { unpainted = true; }; });
  painted(); await tick(); assert.deepEqual(sent, [], "started by the system, in the background");
  visible = true; changed(); await tick(); assert.deepEqual(sent, ["Europe/Lisbon"]);
  visible = false; d.zone = "Asia/Tokyo"; d.now += CLOCK_CHECK_MS; changed(); await tick(); assert.equal(sent.length, 1);
  visible = true; changed(); await tick(); assert.deepEqual(sent, ["Europe/Lisbon", "Asia/Tokyo"]);
  stop(); assert.equal(off, true); assert.equal(unpainted, true);
});

test("the-clock-comes-from-real-use: a phone app opened in front reports after its first frame", () => {
  let uses = 0, painted = () => {};
  onForeground(() => { uses++; }, () => true, () => () => undefined, f => { painted = f; return () => undefined; });
  assert.equal(uses, 0, "not in the task that starts the client");
  painted(); assert.equal(uses, 1);
});

test("the-clock-comes-from-real-use: the entry reports from use only; the phone app counts being in front", () => {
  const entry = readFileSync(new URL("../index.client.tsx", import.meta.url), "utf8");
  assert.equal(entry.match(/clientTimeZoneRpc,/g)?.length, 2, "one import, one call");
  assert.match(entry, /const offUse = Platform\.OS === "web" \? onDomUse\(clock\.use\) : onForeground\(clock\.use, appVisible, onVisibilityChange\);/);
  assert.match(entry, /offUse\(\); clock\.stop\(\);/);
});

test("the device's zone answers from memory at once, is saved behind the reply and read back after a restart", async t => {
  const d = await tempDir(t, "device-zone-"), path = join(d, "client-time-zone.json");
  const disk = await slowFsync(2_000); t.after(() => disk.undo());
  const store = testStore(DeviceZoneStore, d);
  assert.equal(store.value, null);
  assert.equal(store.set("Asia/Tokyo"), true);
  assert.equal(store.value, "Asia/Tokyo"); assert.equal(existsSync(path), false, "answered before the write");
  await until(() => disk.syncs() >= 1);
  assert.equal(store.set("Europe/Lisbon"), true);
  await store.flush();
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { timeZone: "Europe/Lisbon" }, "the newest lands last");
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal(testStore(DeviceZoneStore, d).value, "Europe/Lisbon", "a restarted worker isn't on the host's zone");
  const writes = store.persist.writes;
  store.set("Europe/Lisbon"); assert.equal(store.persist.dirty, false); assert.equal(store.persist.writes, writes, "the same zone writes nothing");
  assert.equal(store.set("Mars/Olympus"), false); assert.equal(store.value, "Europe/Lisbon");
  await writeFile(path, "{ broken");
  assert.equal(testStore(DeviceZoneStore, d).value, null, "a damaged file is no zone, not a crash");
});
