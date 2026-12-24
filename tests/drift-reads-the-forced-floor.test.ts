import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import * as b from "../scripts/scale-budget.mjs";
import { tempDir } from "./support/store-temp-dir.ts";

/**
 * drift-reads-the-forced-floor (2026-12-23): scale-drift judged the idle median, which sits about 10 MB higher when the
 * window was read late, so it moved with the share of late readings and not with the code. It now reads the memory a
 * forced full collection leaves, each reading against its own kind. Readings: tests/fixtures/ci-floor-readings.txt.
 */
type Row = { job: string; forcedFloorMb: number; idleMb: number; waitS: number };
const rows: Row[] = (await readFile("tests/fixtures/ci-floor-readings.txt", "utf8")).split("\n").filter(l => l && !l.startsWith("#"))
  .map(l => { const [job, , floor, , idle, late] = l.split(" "); return { job: job!, forcedFloorMb: Number(floor), idleMb: Number(idle), waitS: Number(late) * 190 }; });
const main = rows.filter(r => r.job === "main");
const kind = (k: "early" | "late", offset = 0) => ({ forcedFloorMb: b.CI_FLOOR_MB[k].p50Mb + offset, waitS: k === "late" ? 190 : 0 });
const mix = (n: number, late: (i: number) => boolean, step = 0) => Array.from({ length: n }, (_, i) => kind(late(i) ? "late" : "early", step + [0, 1, -1][i % 3]!));

test("the levels are the medians of main's own readings, each kind with its count, never a probe's", () => {
  for (const k of ["early", "late"] as const) {
    const own = main.filter(r => b.floorKind(r) === k).map(r => r.forcedFloorMb);
    assert.equal(b.CI_FLOOR_MB[k].readings, own.length); assert.ok(Math.abs(b.CI_FLOOR_MB[k].p50Mb - b.median(own)) < 0.051, `${k}: ${b.median(own)}`);
  }
  const probes = rows.filter(r => r.job === "probe" && b.floorKind(r) === "early").map(r => r.forcedFloorMb);
  assert.ok(b.CI_FLOOR_MB.early.p50Mb - b.median(probes) > b.FLOOR_DRIFT_LIMIT_MB, "a probe job reads early floors lower by more than the limit");
});

test("the share of late readings moves nothing; a step moves it either way", () => {
  for (const late of [() => false, () => true, (i: number) => i % 2 === 0, (i: number) => i % 3 === 0]) {
    assert.equal(b.floorDriftVerdict(mix(b.DRIFT_WINDOW, late)).over, false);
    for (const step of [5, -5]) { const v = b.floorDriftVerdict(mix(b.DRIFT_WINDOW, late, step)); assert.equal(v.over, true); assert.equal(v.shiftMb, step); }
  }
});

test("a reading without a floor, or without its kind, is left out and counted; under a window's worth judges nothing", () => {
  const old = { waitS: 0 }; const none = { forcedFloorMb: null, waitS: 190 }; const unsaid = { forcedFloorMb: 240 };
  const v = b.floorDriftVerdict([old, ...mix(5, () => false), none, unsaid, ...mix(10, () => true)]);
  assert.deepEqual([v.readings, v.late, v.missing, v.enough, v.over], [15, 10, 2, true, false], "the older line is outside the window");
  const few = b.floorDriftVerdict(mix(b.DRIFT_WINDOW - 1, () => false, 30));
  assert.equal(few.enough, false); assert.equal(few.over, false);
  assert.equal(b.floorDriftVerdict([none]).shiftMb, null);
});

test("on main's own readings it flags far less for nothing than the idle median did, and catches +5 MB at any share", () => {
  let s = 11; const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647; const N = 2000;
  const early = main.filter(r => b.floorKind(r) === "early"), late = main.filter(r => b.floorKind(r) === "late");
  const rate = (share: number, step: number) => {
    let floor = 0, idle = 0;
    for (let i = 0; i < N; i++) {
      const w = Array.from({ length: b.DRIFT_WINDOW }, () => { const from = rnd() < share ? late : early; const r = from[Math.floor(rnd() * from.length)]!; return { ...r, forcedFloorMb: r.forcedFloorMb + step, idleMb: r.idleMb + step }; });
      if (b.floorDriftVerdict(w).over) floor++; if (b.idleDriftVerdict(w.map(r => r.idleMb)).over) idle++;
    }
    return { floor: floor / N, idle: idle / N };
  };
  for (const share of [0.3, 0.45, 0.64, 0.8]) {
    const nothing = rate(share, 0), up = rate(share, 5), down = rate(share, -5);
    assert.ok(nothing.floor < 0.03, `${share}: ${JSON.stringify(nothing)}`); assert.ok(up.floor > 0.8, `${share}: ${JSON.stringify(up)}`); assert.ok(down.floor > 0.8, `${share}: ${JSON.stringify(down)}`);
  }
  assert.ok(rate(0.64, 0).idle > 0.4, "the idle median flagged unchanged code");
});

test("scale-readings --drift: a floor step fails either way and names both levels; idle and a missing floor are only printed", async t => {
  const dir = await tempDir(t, "floor-drift-"); let n = 0;
  const run = async (readings: object[]) => {
    const f = join(dir, `r${n++}.jsonl`);
    await writeFile(f, readings.map((r, i) => JSON.stringify({ youngCapMb: b.CI_YOUNG_CAP_MB, at: new Date(Date.UTC(2026, 0, 5) + i * 1_800_000).toISOString(), sha: `c0ffee${String(i).padStart(2, "0")}`, idleMb: b.CI_IDLE_P50_MB + 12, peakMb: b.CI_PEAK_P50_MB, image: null, ...r })).join("\n") + "\n");
    return spawnSync(process.execPath, ["scripts/scale-readings.mjs", "--drift", "--from", f], { encoding: "utf8", timeout: 20_000, env: { ...process.env, GH_TOKEN: "" } });
  };
  const half = (i: number) => i % 2 === 0;
  // Out of phase or not, a floor counts.
  const steady = await run([...mix(10, half), { forcedFloorMb: null, waitS: 0 }, ...mix(8, half).map(r => ({ ...r, inPhase: false }))]);
  assert.equal(steady.status, 0, steady.stderr);
  assert.match(steady.stdout, /^1 of main's last 16 readings have no forced floor/m);
  assert.match(steady.stdout, /^main's last 15 forced floors, .*: median [+-]?0 MB, limit ±3$/m);
  assert.match(steady.stdout, /idle medians pooled .*\(\+12, limit/, "idle 12 MB up is shown and fails nothing");
  const up = await run(mix(20, half, 5)); assert.equal(up.status, 1); assert.match(up.stderr, /::error::main's forced floor moved up 5 MB/);
  const down = await run(mix(20, half, -5)); assert.equal(down.status, 1); assert.match(down.stderr, /::error::main's forced floor moved down 5 MB/);
  const few = await run(mix(b.DRIFT_WINDOW - 1, half, 30)); assert.equal(few.status, 0, few.stderr); assert.match(few.stdout, /; fewer than 15: no verdict$/m);
});

test("idleYoungMb: the largest young generation a heartbeat reported inside the window, null without one, and in no verdict", async () => {
  const beats = [{ at: 5, youngMb: 90 }, { at: 10, youngMb: 12 }, { at: 20, youngMb: 16.5 }, { at: 25, youngMb: null }, { at: 31, youngMb: 80 }];
  assert.equal(b.windowYoungMb(beats, 10, 30), 16.5);
  assert.equal(b.windowYoungMb(beats, 21, 30), null, "a heartbeat without the number says nothing"); assert.equal(b.windowYoungMb([], 0, 9), null);
  const check = await readFile("scripts/scale-check.mjs", "utf8");
  assert.deepEqual(check.match(/idleYoungMb/g)?.length, 4, "a comment, the reading, and the scale-diag line's name and value: nothing judges it");
});
