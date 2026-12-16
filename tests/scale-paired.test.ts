import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as b from "../scripts/scale-budget.mjs";

// over-budget-is-paired and ci-measures-a-capped-young-generation. tests/fixtures/ci-capped-runs.txt: test:scale under
// the cap, one run a line ("run job kind idleMb inPhase judgedPeakMb image coldPeaks"), several runs per job on one runner.
type Run = { run: string; job: string; kind: string; idleMb: number; inPhase: boolean; peakMb: number };
const runs: Run[] = (await readFile("tests/fixtures/ci-capped-runs.txt", "utf8")).split("\n").filter(l => l.trim() && !l.startsWith("#"))
  .map(l => { const [run, job, kind, idle, inPhase, peak] = l.trim().split(/\s+/); return { run, job, kind, idleMb: Number(idle), inPhase: inPhase === "true", peakMb: Number(peak) }; });
const jobs = [...new Set(runs.map(r => `${r.run} ${r.job}`))].map(k => runs.filter(r => `${r.run} ${r.job}` === k));
const plainOf = (job: Run[]) => job.filter(r => r.kind === "plain");
const pooledSd = (key: "idleMb" | "peakMb") => {
  let ss = 0, df = 0;
  for (const job of jobs) { const v = plainOf(job).map(r => r[key]); const m = v.reduce((n, x) => n + x, 0) / v.length; ss += v.reduce((n, x) => n + (x - m) ** 2, 0); df += v.length - 1; }
  return Math.sqrt(ss / df);
};
/** A round as the fallback reads it: verify's head, then base, base, head. */
const round = (h1: Partial<Run>, b1: Partial<Run>, b2: Partial<Run>, h2: Partial<Run>, step = 0) => [
  { tree: "head" as const, idleMb: h1.idleMb! + step, peakMb: h1.peakMb! + step, inPhase: true },
  { tree: "base" as const, idleMb: b1.idleMb, peakMb: b1.peakMb, inPhase: true },
  { tree: "base" as const, idleMb: b2.idleMb, peakMb: b2.peakMb, inPhase: true },
  { tree: "head" as const, idleMb: h2.idleMb! + step, peakMb: h2.peakMb! + step, inPhase: true },
];

test("scale paired: the limits come from the fixture's same-runner spread, as the code comment says", () => {
  assert.ok(jobs.length >= 12 && jobs.every(j => plainOf(j).length >= 3), `${jobs.length} jobs, 3 plain runs each`);
  assert.ok(Math.abs(b.CI_SAME_RUNNER_IDLE_SD_MB - pooledSd("idleMb")) <= 0.05, `idle ${b.CI_SAME_RUNNER_IDLE_SD_MB} vs ${pooledSd("idleMb").toFixed(2)}`);
  assert.ok(Math.abs(b.CI_SAME_RUNNER_PEAK_SD_MB - pooledSd("peakMb")) <= 0.05, `peak ${b.CI_SAME_RUNNER_PEAK_SD_MB} vs ${pooledSd("peakMb").toFixed(2)}`);
  assert.equal(b.PAIRED_IDLE_LIMIT_MB, Math.round(b.PAIR_SDS * b.CI_SAME_RUNNER_IDLE_SD_MB * 10) / 10);
  assert.equal(b.PAIRED_PEAK_LIMIT_MB, Math.round(b.PAIR_SDS * b.CI_SAME_RUNNER_PEAK_SD_MB * 10) / 10);
  assert.equal(b.PAIRS, 2);
});

test("scale paired: a run over budget on runner level alone passes the round, on either leg", () => {
  // Every job's own plain runs as base and head (one tree, one runner): the round reads noise.
  for (const job of jobs) {
    const [p1, p2, p3] = plainOf(job);
    for (const [h1, b1, b2, h2] of [[p1, p2, p3, p1], [p2, p1, p3, p3], [p3, p1, p2, p2]])
      for (const leg of ["idle", "peak"] as const) {
        const v = b.pairedVerdict(round(h1, b1, b2, h2), { leg });
        assert.equal(v.over, false, `${leg} ${job[0].job}: ${JSON.stringify(v)}`);
      }
  }
});

test("scale paired: a real step fails the round: the fixture's planted +10 MB on most runners, +15 nearly always, +20 always", () => {
  let caught = 0, planted = 0; const fifteen: boolean[] = [];
  for (const job of jobs) {
    const [p1, p2, p3] = plainOf(job);
    for (const r of job.filter(x => x.kind === "retain")) {
      planted++;
      // The planted run is the PR's head; the round's second head is planted too (same tree), here the planted run again.
      if (b.pairedVerdict([{ tree: "head", idleMb: r.idleMb, inPhase: true }, { tree: "base", idleMb: p1.idleMb, inPhase: true }, { tree: "base", idleMb: p2.idleMb, inPhase: true }, { tree: "head", idleMb: r.idleMb, inPhase: true }], { leg: "idle" }).over) caught++;
    }
    for (const leg of ["idle", "peak"] as const) {
      // Each of the job's plain runs as the head in turn, the other two as base: +15 on one runner's noise, and +20.
      for (const [h, b1, b2] of [[p1, p2, p3], [p2, p1, p3], [p3, p1, p2]]) {
        fifteen.push(b.pairedVerdict(round(h, b1, b2, h, 15), { leg }).over);
        assert.equal(b.pairedVerdict(round(h, b1, b2, h, 20), { leg }).over, true, `${leg} +20 on ${job[0].job}`);
      }
    }
  }
  assert.ok(planted >= 12 && caught / planted >= 0.75, `planted +10 MB confirmed by the round in ${caught} of ${planted} runs`);
  assert.ok(fifteen.filter(Boolean).length / fifteen.length >= 0.95, `+15 MB confirmed in ${fifteen.filter(Boolean).length} of ${fifteen.length} rounds`);
  const flat = { idleMb: 230, peakMb: 248 };
  assert.equal(b.pairedVerdict(round(flat, flat, flat, flat, b.PAIRED_IDLE_LIMIT_MB + 0.1), { leg: "idle" }).over, true, "just over the limit fails");
  assert.equal(b.pairedVerdict(round(flat, flat, flat, flat, b.PAIRED_IDLE_LIMIT_MB), { leg: "idle" }).over, false, "the limit itself passes");
});

test("scale paired: too few pairs never passes an over-budget reading; one round, one order", () => {
  const flat = { idleMb: 230, peakMb: 248 };
  const r = round(flat, flat, flat, flat);
  assert.equal(b.pairedVerdict(r.map((x, i) => (i === 2 ? { ...x, inPhase: false } : x)), { leg: "idle" }).state, "incomplete");
  assert.equal(b.pairedVerdict(r.map((x, i) => (i === 2 ? { ...x, inPhase: false } : x)), { leg: "peak" }).state, "noise", "a settle doesn't move the peak");
  assert.equal(b.pairedVerdict(r.map((x, i) => (i === 3 ? { ...x, peakMb: null } : x)), { leg: "peak" }).over, true);
  assert.equal(b.pairedVerdict([], { leg: "idle" }).over, true);
  assert.deepEqual(b.pairOrder({ headUsable: true }), ["base", "base", "head"]);
  assert.deepEqual(b.pairOrder({ headUsable: false }), ["head", "base", "base", "head"]);
});

test("scale paired: the check says the budget, the measured value and the paired step in plain words", () => {
  assert.equal(b.budgetLine({ leg: "idle", mb: 238, budgetMb: 236.4 }), "Worker idle memory (median of the idle window): 238 MB, budget 236.4 MB: over by 1.6 MB.");
  assert.match(b.budgetLine({ leg: "peak", mb: 247, budgetMb: 253 }), /peak memory .*: 247 MB, budget 253 MB: within\.$/);
  const flat = { idleMb: 230, peakMb: 248 };
  assert.match(b.pairedLine(b.pairedVerdict(round(flat, flat, flat, flat, 1), { leg: "idle" })), /reads \+1 MB against its base on this runner \(pairs \+1 MB, \+1 MB\), limit [\d.]+ MB: within/);
  assert.match(b.pairedLine(b.pairedVerdict(round(flat, flat, flat, flat, 12), { leg: "peak" })), /\(peak\): this PR reads \+12 MB .* a real step/);
  assert.match(b.pairedLine(b.pairedVerdict([], { leg: "idle" })), /only 0 of 2 base\/head pairs/);
});

test("scale paired: creep under the paired limit, PR after PR, still turns main's scale-drift red", () => {
  const step = Math.floor(b.PAIRED_IDLE_LIMIT_MB) - 1; const flat = { idleMb: 230, peakMb: 248 };
  assert.equal(b.pairedVerdict(round(flat, flat, flat, flat, step), { leg: "idle" }).over, false, "each PR passes the round");
  const readings: number[] = []; let level = b.CI_IDLE_P50_MB; let red = -1;
  for (let merge = 0; merge < 6 && red < 0; merge++) {
    for (let k = 0; k < b.DRIFT_WINDOW; k++) readings.push(level + [0, 1, -1][k % 3]);
    if (b.idleDriftVerdicts(readings.map(idleMb => ({ idleMb, image: null }))).some(v => v.over)) red = merge;
    level += step;
  }
  assert.ok(red > 0, `red after ${red} steps of ${step} MB (limit ${b.DRIFT_LIMIT_MB})`);
});

test("scale paired: only PR CI's verify pairs; test:scale is capped and test:scale:live, the users' path, is not", async () => {
  const readings = await readFile("scripts/scale-readings.mjs", "utf8");
  assert.match(readings, /idleDriftVerdicts\(all\)/, "--drift judges against the absolute CI_IDLE_P50_MB, never a base");
  assert.match(readings, /peakDriftVerdict\(read\)/);
  const ci = await readFile(".github/workflows/ci.yml", "utf8");
  assert.match(ci, /- run: npm run verify\n\s+env:\n\s+SCALE_PAIRED_FALLBACK: \$\{\{ runner\.temp \}\}\/scale-over-budget\.json/);
  assert.match(ci, /node scripts\/scale-paired\.mjs "\$READING"/);
  assert.doesNotMatch(await readFile(".github/workflows/publish-npm.yml", "utf8"), /SCALE_PAIRED_FALLBACK/, "a release's gate is the plain budget");
  const check = await readFile("scripts/scale-check.mjs", "utf8");
  assert.match(check, /process\.env\.SCALE_PAIRED_FALLBACK && !REPORT_ONLY/);
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  assert.match(pkg.scripts["test:scale"], new RegExp(`--young-cap ${b.CI_YOUNG_CAP_MB}\\b`));
  assert.doesNotMatch(pkg.scripts["test:scale:live"], /--young-cap/, "the users' path stays uncapped");
  const paired = await readFile("scripts/scale-paired.mjs", "utf8");
  assert.doesNotMatch(paired, /\bwhile\s*\(|retry/i, "one round, no retries");
});

test("scale planted: the planted runs parse per job and the table reads over budget, confirmed and caught", () => {
  const diag = (idle: number, peak: number) => `scale-diag ${JSON.stringify({ idleMedianMb: idle, judgedPeakMb: peak, idleInPhase: true, youngCapMb: 8 })}`;
  const log = ["PLANTED-RUN 0", diag(230, 248), "PLANTED-RUN 10", diag(241, 258), "PLANTED-RUN 15", diag(245, 263), "PLANTED-RUN 20", diag(250, 268), "PLANTED-RUN 0", diag(231, 247)].join("\n");
  const job = b.plantedRuns(log);
  assert.deepEqual(job.map(r => [r.mb, r.idleMb, r.peakMb]), [[0, 230, 248], [10, 241, 258], [15, 245, 263], [20, 250, 268], [0, 231, 247]]);
  const rows = b.plantedTable([job], { idleBudgetMb: 236.4, peakBudgetMb: 253 });
  assert.deepEqual(rows.map(r => [r.mb, r.leg, r.caughtRate]), [[10, "idle", 1], [10, "peak", 1], [15, "idle", 1], [15, "peak", 1], [20, "idle", 1], [20, "peak", 1]]);
  assert.equal(b.plantedTable([job], { idleBudgetMb: 260, peakBudgetMb: 280 })[0].caughtRate, 0, "under budget is not caught");
});

test("scale planted: with today's budgets the fixture's planted +10 MB fails the PR on most runs and no plain run fails it", () => {
  // The fixture's +10 MB runs (scale-check --retain-mb 10), read as the planted workflow reads them: over the leg's budget
  // AND over the paired limit against the job's own plain runs. A PR fails when either leg is both.
  const planted = jobs.map(job => job.map(r => ({ mb: r.kind === "retain" ? 10 : 0, idleMb: r.idleMb, peakMb: r.peakMb, inPhase: r.inPhase })));
  const rows = b.plantedTable(planted, { idleBudgetMb: b.REALISTIC_IDLE_BUDGET_MB, peakBudgetMb: b.REALISTIC_PEAK_BUDGET_MB }).filter(r => r.mb === 10);
  for (const r of rows) assert.ok(r.runs >= 12 && r.caughtRate! >= 0.75, `${r.leg}: +10 MB caught in ${r.caughtRate} of ${r.runs}`);
  let caught = 0, n = 0;
  for (const job of planted) {
    const plain = job.filter(r => r.mb === 0); const mean = (k: "idleMb" | "peakMb") => plain.reduce((t, r) => t + r[k], 0) / plain.length;
    for (const r of job.filter(r => r.mb === 10)) {
      n++;
      if ((r.idleMb > b.REALISTIC_IDLE_BUDGET_MB && r.idleMb - mean("idleMb") > b.PAIRED_IDLE_LIMIT_MB) || (r.peakMb > b.REALISTIC_PEAK_BUDGET_MB && r.peakMb - mean("peakMb") > b.PAIRED_PEAK_LIMIT_MB)) caught++;
    }
  }
  assert.ok(caught / n >= 0.9, `+10 MB fails the PR in ${caught} of ${n} runs`);
  // Plain runs: at most 1 in 20 over a budget, and those go to the round, where noise passes (tests above).
  const plain = runs.filter(r => r.kind === "plain");
  assert.ok(plain.filter(r => r.idleMb > b.REALISTIC_IDLE_BUDGET_MB || r.peakMb > b.REALISTIC_PEAK_BUDGET_MB).length / plain.length <= 0.05, "plain runs rarely read over");
});

test("scale-probe.yml caps both trees, so a base older than --young-cap is read under the same cap", async () => {
  const wf = await readFile(".github/workflows/scale-probe.yml", "utf8");
  assert.match(wf, new RegExp(`NODE_OPTIONS: --max-semi-space-size=${b.CI_YOUNG_CAP_MB}\\n`));
});

/**
 * 2026-12-16 review of #919: ci.yml runs verify on pushes to main and release/** too, where the commit is a squash merge
 * or a cherry-pick with one parent and its merge base with origin/main is itself. Base == head reads ~0, which would
 * pass an over-budget reading unconfirmed. pairedBase picks a tree that isn't HEAD, or the round fails and says why.
 */
test("scale paired: the base is never the commit itself, on a PR merge ref, a main push and a release push", async () => {
  const [H, P, M, B, T] = ["h".repeat(40), "p".repeat(40), "m".repeat(40), "b".repeat(40), "t".repeat(40)];
  // A PR: CI's merge ref has two parents; the first is main as the merge saw it.
  assert.deepEqual(b.pairedBase({ event: "pull_request", ref: "refs/pull/7/merge", head: H, parents: [M, P] }).base, M);
  // A push to main: the tip before the push when it's an ancestor (a push of several commits is judged whole), else HEAD^.
  assert.deepEqual(b.pairedBase({ event: "push", ref: "refs/heads/main", head: H, parents: [P], before: B, beforeIsAncestor: true }).base, B);
  assert.deepEqual(b.pairedBase({ event: "push", ref: "refs/heads/main", head: H, parents: [P], before: B, beforeIsAncestor: false }).base, P, "a force-pushed before is not a base");
  assert.deepEqual(b.pairedBase({ event: "push", ref: "refs/heads/main", head: H, parents: [P], before: "0".repeat(40) }).base, P);
  // Never the merge base with origin/main on a push: that is HEAD itself.
  assert.notEqual(b.pairedBase({ event: "push", ref: "refs/heads/main", head: H, parents: [P], mergeBase: H }).base, H);
  // A release/** push: its tip before the push; a new release branch: the stable tag it was cut from, so every
  // cherry-pick on it is judged, not only the last; HEAD^ when no tag is found.
  assert.deepEqual(b.pairedBase({ event: "push", ref: "refs/heads/release/v2.8.1", head: H, parents: [P], before: B, beforeIsAncestor: true, releaseTag: T }).base, B);
  assert.deepEqual(b.pairedBase({ event: "push", ref: "refs/heads/release/v2.8.1", head: H, parents: [P], before: "0".repeat(40), releaseTag: T }).base, T);
  assert.deepEqual(b.pairedBase({ event: "push", ref: "refs/heads/release/v2.8.1", head: H, parents: [P], before: "0".repeat(40) }).base, P);
  // The guard: a base equal to the head, or none, fails the round with a plain line.
  const same = b.pairedBase({ event: "push", ref: "refs/heads/main", head: H, parents: [H] });
  assert.equal(same.base, null); assert.match(same.error!, /no base to compare with \(the previous commit on this branch \(HEAD\^\) is this commit itself\), so the over-budget reading stands\./);
  assert.match(b.pairedBase({ event: "workflow_dispatch", head: H, parents: [P], mergeBase: H }).error!, /is this commit itself/);
  assert.match(b.pairedBase({ event: "push", ref: "refs/heads/main", head: H, parents: [] }).error!, /is missing/);
  // The wiring: CI hands the script the push's before, and the script stops on the guard before building anything.
  const ci = await readFile(".github/workflows/ci.yml", "utf8");
  assert.match(ci, /PAIRED_BEFORE: \$\{\{ github\.event\.before \}\}/);
  const paired = await readFile("scripts/scale-paired.mjs", "utf8");
  assert.ok(paired.indexOf("if (error)") > 0 && paired.indexOf("if (error)") < paired.indexOf('git("worktree", "add"'), "the guard runs before the base is built");
});
