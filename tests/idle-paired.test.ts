import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as b from "../scripts/scale-budget.mjs";

// idle-over-budget-is-paired: an over-budget idle median is judged again on its own runner, head against base.
// tests/fixtures/ci-idle-pairs.txt: same-runner, in-phase pairs of trees at one idle level ("source job head base").
const fixture = (await readFile("tests/fixtures/ci-idle-pairs.txt", "utf8")).split("\n").filter(l => l.trim() && !l.startsWith("#"))
  .map(l => { const [source, job, head, base] = l.trim().split(/\s+/); return { source, job, head: Number(head), base: Number(base) }; });
const diffs = fixture.map(p => p.head - p.base);
const sd = (xs: number[]) => { const m = xs.reduce((n, x) => n + x, 0) / xs.length; return Math.sqrt(xs.reduce((n, x) => n + (x - m) ** 2, 0) / (xs.length - 1)); };
/** The readings the fallback sees, in the order it runs: verify's head, then base, base, head. */
const run = (p1: { head: number; base: number }, p2: { head: number; base: number }, stepMb = 0) => [
  { tree: "head" as const, idleMb: p1.head + stepMb, inPhase: true },
  { tree: "base" as const, idleMb: p1.base, inPhase: true },
  { tree: "base" as const, idleMb: p2.base, inPhase: true },
  { tree: "head" as const, idleMb: p2.head + stepMb, inPhase: true },
];

test("idle-paired: the limit is derived from the fixture's same-runner pairs, as the code comment says", () => {
  assert.ok(fixture.length >= 8, `at least 8 pairs (${fixture.length})`);
  assert.equal(b.CI_IDLE_PAIR_P50_MB, b.median(diffs));
  assert.equal(b.CI_IDLE_PAIR_SD_MB, Math.round(sd(diffs) * 100) / 100);
  assert.equal(b.PAIRED_IDLE_LIMIT_MB, Math.ceil(b.CI_IDLE_PAIR_P50_MB + b.IDLE_PAIR_SDS * b.CI_IDLE_PAIR_SD_MB / Math.sqrt(b.IDLE_PAIRS)));
  // Tighter than the per-run idle budget's own headroom over the median: the pairs only ever narrow a verdict.
  assert.ok(b.PAIRED_IDLE_LIMIT_MB < b.REALISTIC_IDLE_BUDGET_MB - b.CI_IDLE_P50_MB, `${b.PAIRED_IDLE_LIMIT_MB} under the budget's headroom`);
});

test("idle-paired: an over-budget reading that is only its runner passes on the pairs", () => {
  // Every two fixture pairs as one fallback run (the runner's level is in both trees, so it drops out).
  for (let i = 0; i < fixture.length; i++) for (let j = 0; j < fixture.length; j++) {
    if (i === j) continue;
    const v = b.pairedIdleVerdict(run(fixture[i], fixture[j]));
    assert.equal(v.state, "noise", `pairs ${i},${j}: ${JSON.stringify(v)}`);
    assert.equal(v.over, false);
  }
  // A high runner: both trees read 263 and 255 there (#890's level), and the pairs pass.
  assert.equal(b.pairedIdleVerdict(run({ head: 263, base: 262 }, { head: 260, base: 261 })).state, "noise");
});

test("idle-paired: a real idle regression fails on the pairs", () => {
  // +15 MB, about what scale-check --retain-mb 15 holds, on any two fixture pairs.
  for (let i = 0; i + 1 < fixture.length; i++) {
    const v = b.pairedIdleVerdict(run(fixture[i], fixture[i + 1], 15));
    assert.equal(v.state, "step", `pairs ${i},${i + 1}: ${JSON.stringify(v)}`);
    assert.equal(v.over, true);
  }
  // Just over the limit fails, the limit itself passes.
  const flat = { head: 240, base: 240 };
  assert.equal(b.pairedIdleVerdict(run(flat, flat, b.PAIRED_IDLE_LIMIT_MB + 1)).over, true);
  assert.equal(b.pairedIdleVerdict(run(flat, flat, b.PAIRED_IDLE_LIMIT_MB)).over, false);
});

test("idle-paired: too few in-phase pairs never passes an over-budget reading", () => {
  const flat = { head: 240, base: 240 };
  const outOfPhase = run(flat, flat).map((r, i) => (i === 2 ? { ...r, inPhase: false } : r));
  const v = b.pairedIdleVerdict(outOfPhase);
  assert.equal(v.state, "incomplete"); assert.equal(v.over, true);
  const failed = run(flat, flat).map((r, i) => (i === 3 ? { ...r, idleMb: null } : r));
  assert.equal(b.pairedIdleVerdict(failed).state, "incomplete");
  assert.equal(b.pairedIdleVerdict([]).over, true);
});

test("idle-paired: the order alternates which tree goes first, and an out-of-phase verify reading is replaced", () => {
  assert.deepEqual(b.idlePairOrder({ headInPhase: true }), ["base", "base", "head"]);
  const flat = { head: 240, base: 240 };
  // verify's head was out of phase: it doesn't pair, and the fallback reads head, base, base, head.
  assert.deepEqual(b.idlePairOrder({ headInPhase: false }), ["head", "base", "base", "head"]);
  const readings = [{ tree: "head" as const, idleMb: 290, inPhase: false }, ...run(flat, flat)];
  assert.equal(b.pairedIdleVerdict(readings).state, "noise");
});

test("idle-paired: creep under the paired limit, PR after PR, still turns main's scale-drift red", () => {
  // Each PR adds a step the pairs pass (under PAIRED_IDLE_LIMIT_MB, so each passes its own over-budget fallback).
  const step = b.PAIRED_IDLE_LIMIT_MB - 1; const flat = { head: 240, base: 240 };
  assert.equal(b.pairedIdleVerdict(run(flat, flat, step)).over, false, "each PR passes the pairs");
  // main's readings after each such merge, 4 merges apart: scale-drift judges them against the absolute CI_IDLE_P50_MB,
  // never against a PR's base, so the steps add up.
  const readings: number[] = []; let level = b.CI_IDLE_P50_MB; let red = -1;
  for (let merge = 0; merge < 6 && red < 0; merge++) {
    for (let k = 0; k < b.DRIFT_WINDOW; k++) readings.push(level + [0, 1, -1][k % 3]);
    if (b.idleDriftVerdicts(readings.map(idleMb => ({ idleMb, image: null }))).some(v => v.over)) red = merge;
    level += step;
  }
  assert.ok(red > 0 && red * step > b.DRIFT_LIMIT_MB - step, `red after ${red} steps of ${step} MB (limit ${b.DRIFT_LIMIT_MB})`);
});

test("idle-paired: scale-drift judges the absolute budget median, and CI wires the fallback only into PR CI's verify", async () => {
  const readings = await readFile("scripts/scale-readings.mjs", "utf8");
  assert.match(readings, /idleDriftVerdicts\(all\)/, "--drift judges against the defaults (CI_IDLE_P50_MB), not a base");
  assert.equal(b.idleDriftVerdicts([])[0].p50Mb, b.CI_IDLE_P50_MB);
  const ci = await readFile(".github/workflows/ci.yml", "utf8");
  assert.match(ci, /- run: npm run verify\n\s+env:\n\s+SCALE_IDLE_PAIRED_FALLBACK: \$\{\{ runner\.temp \}\}\/idle-over-budget\.json/);
  assert.match(ci, /node scripts\/idle-paired\.mjs "\$READING"/);
  const publish = await readFile(".github/workflows/publish-npm.yml", "utf8");
  assert.doesNotMatch(publish, /SCALE_IDLE_PAIRED_FALLBACK/, "a release's gate stays the plain budget");
  const check = await readFile("scripts/scale-check.mjs", "utf8");
  assert.match(check, /process\.env\.SCALE_IDLE_PAIRED_FALLBACK && !REPORT_ONLY/);
});
