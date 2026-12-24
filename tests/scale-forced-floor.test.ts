import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tempDir } from "./support/store-temp-dir.ts";
import { until } from "./support/until.ts";
import * as b from "../scripts/scale-budget.mjs";

/** idle-floor-is-forced-once (invariant 1177): one full collection, asked for from outside after every other reading. */
const PRELOAD = resolve("scripts/scale-forced-gc.cjs");

test("forced floor: the median of FLOOR_SAMPLES samples after the worker's own answer, or null with the reason", () => {
  const askedAt = 50_000; const pid = 41; const at = askedAt + 40;
  const samples = (mb: number[], from = at + b.FLOOR_SETTLE_MS) => mb.map((x, i) => ({ at: from + i * 500, mb: x }));
  const ok = { pid, at, ok: true, ms: 80 }; const timed = samples([212, 213, 214, 230]);
  assert.deepEqual(b.forcedFloor({ answer: ok, askedAt, pid, timed }), { mb: 213.5, why: null });
  const why = (reading: Parameters<typeof b.forcedFloor>[0]) => { const f = b.forcedFloor(reading); assert.equal(f.mb, null, JSON.stringify(f)); return f.why; };
  assert.equal(why({ answer: null, askedAt, pid, timed }), "no answer from the worker");
  assert.equal(why({ answer: { ...ok, pid: 42 }, askedAt, pid, timed }), "another process answered");
  assert.equal(why({ answer: { ...ok, at: askedAt - 1 }, askedAt, pid, timed }), "the answer is older than the request");
  assert.equal(why({ answer: { pid, at, ok: false, error: "gc is not a function" }, askedAt, pid, timed }), "the collection failed: gc is not a function");
  assert.equal(why({ answer: ok, askedAt, pid, timed: timed.slice(1) }), "too few samples after the collection");
  assert.equal(why({ answer: ok, askedAt, pid, timed: samples([212, 213, NaN, 230]) }), "too few samples after the collection");
  assert.equal(why({ answer: ok, askedAt, pid, timed: samples([212, 213, 214, 230], at) }), "too few samples after the collection", "samples before the settle delay don't count");
});

test("forced floor: a timer that fires early costs one more sample, not the reading, and a dead worker still ends with the reason", async () => {
  const askedAt = 50_000; const pid = 41; const at = askedAt + 40; const answer = { pid, at, ok: true, ms: 80 };
  // The clock moves only when the reader sleeps; the first wait comes back `earlyMs` too soon.
  const run = async (earlyMs: number, readMb: (n: number) => number) => {
    let now = at + 60, sleeps = 0, reads = 0;
    const timed = await b.floorSamples({
      at, now: () => now, sleep: async ms => { now += sleeps++ ? ms : ms - earlyMs; },
      readMb: async () => { const mb = readMb(reads++); if (mb < 0) throw new Error("ENOENT"); return mb; },
    });
    return { timed, floor: b.forcedFloor({ answer, askedAt, pid, timed }) };
  };
  const onTime = await run(0, n => 212 + n);
  assert.equal(onTime.timed.length, b.FLOOR_SAMPLES); assert.deepEqual(onTime.floor, { mb: 213.5, why: null });
  const early = await run(1, n => 211 + n);
  assert.equal(early.timed[0]!.at, at + b.FLOOR_SETTLE_MS - 1, "the first sample is a millisecond before the mark");
  assert.deepEqual(early.floor, { mb: 213.5, why: null }, "read from the four samples past the mark, never the early one");
  const dead = await run(1, n => (n < 2 ? 212 : -1));
  assert.equal(dead.timed.length, 3, "it stops at the first sample it can't read");
  assert.deepEqual(dead.floor, { mb: null, why: "too few samples after the collection", samples: [212, 212, null].map((mb, i) => ({ ms: b.FLOOR_SETTLE_MS - 1 + i * b.FLOOR_SAMPLE_MS, mb })) }, "a missing floor says when each sample was taken");
  // A clock that never reaches the mark: the tries are bounded.
  const stuck = await b.floorSamples({ at, now: () => at, sleep: async () => {}, readMb: async () => 212 });
  assert.equal(stuck.length, b.FLOOR_MAX_TRIES);
});

test("forced floor: the preload collects in a plugin process on SIGUSR2, says when it is ready, and leaves others alone", async t => {
  const dir = await tempDir(t, "forced-gc-"); const file = join(dir, "forced-gc.json");
  const script = join(dir, "plugin-process.cjs");
  // Garbage the worker no longer holds: only a collection gives it back.
  await writeFile(script, "for (let i = 0; i < 300; i++) new Array(131072).fill(i + 0.5);\nsetInterval(() => {}, 1e3);\n");
  const child = spawn(process.execPath, ["--require", PRELOAD, script], { env: { ...process.env, SCALE_FORCED_GC_FILE: file }, stdio: "ignore" });
  t.after(() => { child.kill("SIGKILL"); });
  await until(() => existsSync(`${file}.ready`), "the preload's ready file");
  assert.equal(Number(await readFile(`${file}.ready`, "utf8")), child.pid, "ready names the process with the handler");
  assert.equal(existsSync(file), false, "no collection before it is asked for");
  const askedAt = Date.now(); child.kill("SIGUSR2");
  await until(() => existsSync(file), "the answer after the collection");
  const answer = JSON.parse(await readFile(file, "utf8")) as { pid: number; at: number; ok: boolean; error?: string };
  assert.ok(answer.ok, JSON.stringify(answer));
  assert.equal(answer.pid, child.pid);
  assert.ok(answer.at >= askedAt);
  assert.equal(child.exitCode, null, "the process lives on");
  // Another process with the same environment (the daemon, an agent) has no handler and never says ready.
  const other = join(dir, "other.json");
  const listeners = execFileSync(process.execPath, ["--require", PRELOAD, "-e", "process.stdout.write(String(process.listenerCount('SIGUSR2')))", "daemon"], { encoding: "utf8", env: { ...process.env, SCALE_FORCED_GC_FILE: other } });
  assert.equal(listeners, "0"); assert.equal(existsSync(`${other}.ready`), false);
});

test("forced floor: scale-check asks for it after every other reading of that worker, and only of a ready one", async () => {
  const src = await readFile("scripts/scale-check.mjs", "utf8");
  const at = (text: string) => { const i = src.indexOf(text); assert.ok(i > 0 && src.indexOf(text, i + 1) < 0, `once in scale-check: ${text}`); return i; };
  const ask = at("worker.forcedFloor = await readForcedFloor(pid)");
  for (const before of ["const judged = idleSamples.filter(", "const cpuPct = Math.round(", "const memoryIdle = await memory();", "const idleFloors = phased", "worker = { pid, idleWindow:", "worker.idleSettles = settlesAround(", "tracing = false; await tracer;", "worker.runner = await runnerFacts(pid)"])
    assert.ok(at(before) < ask, `read before the collection: ${before}`);
  assert.match(src.slice(at("worker = { pid, idleWindow:"), ask), /lifetimePeakRssMb/, "the lifetime peak is read before it");
  assert.ok(ask < at("later.push(await laterColdStart())"), "the later cold starts are new processes, after it");
  const body = src.slice(at("async function readForcedFloor(pid)"));
  assert.ok(body.indexOf(".ready`") > 0 && body.indexOf(".ready`") < body.indexOf('process.kill(pid, "SIGUSR2")'), "readiness is checked before the signal");
  assert.ok(body.indexOf("rm(forcedGcFile") < body.indexOf('process.kill(pid, "SIGUSR2")'), "an older answer is gone before the request");
  // Only the probe and scale-drift judge it (drift-reads-the-forced-floor): no idle verdict and no per-run budget takes it.
  const budget = await readFile("scripts/scale-budget.mjs", "utf8");
  assert.doesNotMatch(budget.slice(budget.indexOf("export function idleDriftVerdict("), budget.indexOf(" * drift-reads-the-forced-floor (2026-12-23)")), /forcedFloor/);
  assert.doesNotMatch(b.idleVerdict.toString() + b.peakVerdict.toString() + b.pairedVerdict.toString(), /forcedFloor/);
  // Test harness only: nothing the package ships names it.
  const { files } = JSON.parse(await readFile("package.json", "utf8")) as { files: string[] };
  assert.equal(files.some(f => f === "scripts/" || f.includes("scale-forced-gc")), false);
});

test("scale-readings prints the forced floor apart from the natural one, its reasons, and the share of late readings", async t => {
  const line = (extra: object) => `scale-diag ${JSON.stringify({ idleMedianMb: 236, ...extra })}`;
  const [r] = b.scaleDiagReadings(line({ idleFloorMb: 216, forcedFloorMb: 209.5, forcedFloorWhy: null, idleWaitS: 190 }));
  assert.equal(r!.floorMb, 216); assert.equal(r!.forcedFloorMb, 209.5); assert.equal(r!.waitS, 190);
  const [none] = b.scaleDiagReadings(line({ idleFloorMb: 216, forcedFloorMb: null, forcedFloorWhy: "no answer from the worker" }));
  assert.equal(none!.forcedFloorMb, null, "a missing forced floor never takes the natural one"); assert.equal(none!.forcedFloorWhy, "no answer from the worker");
  assert.equal("forcedFloorMb" in b.scaleDiagReadings(line({}))[0]!, false, "lines from before it say nothing");
  assert.deepEqual(b.lateShare([{ waitS: 0 }, { waitS: 190 }, {}, { waitS: 0 }]), { late: 1, of: 3 });
  assert.equal(b.lateShare([{}]), null);
  const file = join(await tempDir(t, "forced-readings-"), "readings.jsonl");
  const rows = [{ forcedFloorMb: 209, floorMb: 216, waitS: 190 }, { forcedFloorMb: 211, floorMb: null, waitS: 0 }, { forcedFloorMb: null, forcedFloorWhy: "no answer from the worker", floorMb: 218, waitS: 0 }];
  await writeFile(file, rows.map((x, i) => JSON.stringify({ at: `2026-12-22T0${i}:00:00Z`, sha: `c0ffee0${i}`, idleMb: 236, peakMb: 240, image: null, youngCapMb: b.CI_YOUNG_CAP_MB, ...x })).join("\n") + "\n");
  const out = execFileSync(process.execPath, ["scripts/scale-readings.mjs", "--from", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.match(out, /^idle floor: 2 of 3 readings, median 217 MB/m);
  assert.match(out, /^forced floor: 2 of 3 readings, median 210 MB/m);
  assert.match(out, /^ {2}no forced floor, no answer from the worker: 1$/m);
  assert.match(out, /^late readings .*: 1 of 3 readings \(33 %\)$/m);
  const drift = execFileSync(process.execPath, ["scripts/scale-readings.mjs", "--drift", "--from", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.match(drift, /1 of 3 in the drift window \(33 %\)/);
});
