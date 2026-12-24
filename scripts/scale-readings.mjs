#!/usr/bin/env node
// CI's test:scale readings (idle-budget-follows-main): each verify job's `scale-diag` line, read back from GitHub
// Actions logs with the gh CLI. Plain node and gh, no npm install, so CI's scale-drift job runs it on a bare checkout.
//
//   node scripts/scale-readings.mjs --drift
//     main's latest DRIFT_WINDOW forced floors, each against its own kind's level, early or late (floorDriftVerdict), and
//     its judged peaks; exits 1 when either drifted. The idle medians, pooled and per known runner image
//     (idleDriftVerdicts), are printed with each reading's image and not judged. With --suspect (main's CI scale-drift job): a step is only suspect
//     (drift-is-judged-by-its-probe), so it warns instead, writes step=true to $GITHUB_OUTPUT and exits 0; the
//     scale-drift-probe job then gets a same-runner paired probe, and scale-drift-judge.yml judges it.
//   node scripts/scale-readings.mjs --since 2026-11-30T05:38:00Z [--branch main|all] [--limit 200] [--write]
//     every reading since then, with its commit, and the median and standard deviation a budget would take; --write
//     puts the idle medians, in CI's order, each with its runner image, in tests/fixtures/ci-idle-rss.txt (then set
//     CI_IDLE_P50_MB/CI_IDLE_UPPER_SD_MB/CI_IDLE_IMAGE_GAP_MB/CI_IDLE_MIX_WINDOW_SD_MB and CI_IDLE_IMAGES; it prints each).
//
// Re-deriving (scripts/scale-budget.mjs): from readings at main's current level only (start --since after the step),
// at least MIN_READINGS of them. Main's own runs count; so do PR runs (--branch all: every branch but probe/*, whose
// runs are deliberate regressions). Every attempt of a run is read (runAttempts): a re-run hides the attempt it replaced.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { CI_YOUNG_CAP_MB, underCap, CI_IDLE_P50_MB, CI_IDLE_UPPER_SD_MB, CI_IDLE_MIX_WINDOW_SD_MB, CI_IDLE_IMAGES, robustSdMb, upperSpreadMb, DRIFT_WINDOW, DRIFT_HOURS, DRIFT_MIN_READINGS, MIN_READINGS, idleDriftVerdicts, CI_FLOOR_MB, floorDriftVerdict, floorKind, lateShare, medianSpreadMb, peakDriftVerdict, median, runAttempts, runCountsForReadings, scaleDiagReadings } from "./scale-budget.mjs";

const exec = promisify(execFile);
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const DRIFT = process.argv.includes("--drift");
const SUSPECT = process.argv.includes("--suspect");
/** A step either way: red, or with --suspect a warning and step=true for the scale-drift-probe job. */
async function stepped(message) {
  if (!SUSPECT) { console.error(`::error::${message}`); process.exitCode = 1; return; }
  console.log(`::warning title=scale-drift step::${message} Suspect until the same-runner paired probe decides (scale-drift-probe, scale-drift-judge.yml).`);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "step=true\n");
}
const branch = arg("branch", "main");
const since = arg("since", null);
// --drift reads enough runs for each known image to fill its own window (idle-is-judged-per-runner-image).
const limit = Number(arg("limit", DRIFT ? String(DRIFT_WINDOW * 4) : "200"));

const gh = async (...args) => (await exec("gh", args, { maxBuffer: 256 * 1024 * 1024 })).stdout;
// --from <file.jsonl>: recorded readings ({ at, sha, idleMb, peakMb } a line) instead of GitHub's, for tests.
const from = arg("from", null);
const repo = from ? null : process.env.GITHUB_REPOSITORY || JSON.parse(await gh("repo", "view", "--json", "nameWithOwner")).nameWithOwner;

/** The CI workflow's runs on the branch (or every branch but probes, --branch all), newest first (push runs for main: what main itself read). */
async function runs() {
  const out = []; let page = 1;
  while (out.length < limit) {
    const query = `repos/${repo}/actions/workflows/ci.yml/runs?${branch === "all" ? "" : `branch=${encodeURIComponent(branch)}&`}per_page=100&page=${page}${branch === "main" ? "&event=push" : ""}${since ? `&created=${encodeURIComponent(`>=${since}`)}` : ""}`;
    const got = JSON.parse(await gh("api", query)).workflow_runs ?? [];
    out.push(...got.filter(runCountsForReadings));
    if (got.length < 100) break; page++;
  }
  return out.slice(0, limit);
}

/** One run's readings: each attempt's tests job's scale-diag lines (none for an attempt whose tests never got that far). Runs
 * before round-leaves-the-pr-slot (2026-12-17) named that job "verify"; "verify" is now the gate, with no readings. */
async function readings(run) {
  const out = [];
  for (const attempt of runAttempts(run)) {
    const jobs = JSON.parse(await gh("api", `repos/${repo}/actions/runs/${run.id}/attempts/${attempt}/jobs`)).jobs ?? [];
    const verify = jobs.find(j => j.name === "tests") ?? jobs.find(j => j.name === "verify");
    if (!verify) continue;
    const log = await gh("api", "--allow-escape-sequences", `repos/${repo}/actions/jobs/${verify.id}/logs`).catch(() => "");
    out.push(...scaleDiagReadings(log).map(r => ({ ...r, at: verify.started_at ?? run.created_at, sha: run.head_sha.slice(0, 8), run: run.id, attempt })));
  }
  return out;
}

const read = [];
if (from) read.push(...(await readFile(from, "utf8")).split("\n").filter(Boolean).map(l => JSON.parse(l)));
else for (const run of await runs()) read.push(...await readings(run));
read.sort((a, b) => a.at.localeCompare(b.at));
// ci-measures-a-capped-young-generation: only readings under test:scale's young-generation cap describe the budgets;
// readings from before it (or another cap) are another measure and leave every number here.
{ const other = read.filter(r => !underCap(r)).length; if (other) { console.log(`${other} of ${read.length} readings not under the ${CI_YOUNG_CAP_MB} MB young-generation cap (another measure): left out`); read.splice(0, read.length, ...read.filter(underCap)); } }
// idle-reading-waits-out-a-settle: the idle budget and its drift read in-phase readings only (no settle from
// SETTLE_CLEAR_MS before the window to its end); a reading that can't say (no settles on its line) counts. The peak
// doesn't depend on the idle window's phase, so its drift reads every reading.
const all = read.filter(r => r.inPhase !== false);
if (all.length < read.length) console.log(`${read.length - all.length} of ${read.length} readings out of phase (a settle in or just before the idle window): left out of the idle numbers`);
const idle = all.map(r => r.idleMb);
/** idle-floor-is-forced-once: how many in-phase readings were read late, so a median that moved with them says so. */
function sayLate(readings, what) {
  const s = lateShare(readings);
  if (s) console.log(`late readings (the window waited, so a higher point of the sawtooth): ${s.late} of ${s.of} ${what} (${Math.round(s.late / s.of * 100)} %)`);
}

if (DRIFT) {
  const verdicts = idleDriftVerdicts(all);
  sayLate(all.slice(-DRIFT_WINDOW), "in the drift window");
  // Every reading an idle verdict read, oldest first, each with its runner image.
  const judged = new Set(); const byImage = new Map();
  all.slice(-DRIFT_WINDOW).forEach(r => judged.add(r));
  for (const image of Object.keys(CI_IDLE_IMAGES)) all.filter(r => r.image === image).slice(-DRIFT_WINDOW).forEach(r => judged.add(r));
  for (const r of all.filter(r => judged.has(r))) console.log(`${r.at} ${r.sha} idle ${r.idleMb} MB [${r.image ?? "image unknown"}]${r.cpu ? ` (${r.cpu})` : ""}`);
  for (const r of all.slice(-DRIFT_WINDOW)) if (r.image && !CI_IDLE_IMAGES[r.image]) byImage.set(r.image, (byImage.get(r.image) ?? 0) + 1);
  for (const [image, n] of byImage) console.log(`runner image ${image}: ${n} of the last ${DRIFT_WINDOW}; fewer than MIN_READINGS (${MIN_READINGS}) in the budget's fixture, so it is read only in the pooled window`);
  for (const v of verdicts) {
    const what = v.image ? `on runner image ${v.image}` : "pooled (every runner image)";
    console.log(`main's last ${v.readings} test:scale idle medians ${what}: median ${v.medianMb} MB, budget median ${v.p50Mb} (${v.shiftMb >= 0 ? "+" : ""}${v.shiftMb}, limit ±${v.limitMb})`);
  }
  console.log("the idle medians above are printed, not judged (drift-reads-the-forced-floor)");
  // drift-reads-the-forced-floor: main's level, each forced floor against its own kind's. Every reading counts, in phase
  // or not: the collection puts them all in one state.
  const f = floorDriftVerdict(read);
  for (const r of f.judged) console.log(`${r.at} ${r.sha} forced floor ${r.forcedFloorMb} MB, ${floorKind(r)} (level ${CI_FLOOR_MB[floorKind(r)].p50Mb}) [${r.image ?? "image unknown"}]`);
  if (f.missing) console.log(`${f.missing} of main's last ${f.readings + f.missing} readings have no forced floor or don't say early or late: left out`);
  console.log(`main's last ${f.readings} forced floors, each against its own kind's level (early ${CI_FLOOR_MB.early.p50Mb}, late ${CI_FLOOR_MB.late.p50Mb}; ${f.late} of ${f.readings} late): ${f.shiftMb === null ? "none" : `median ${f.shiftMb >= 0 ? "+" : ""}${f.shiftMb} MB`}, limit ±${f.limitMb}${f.enough ? "" : `; fewer than ${DRIFT_WINDOW}: no verdict`}`);
  if (f.over) {
    const up = f.shiftMb > 0;
    await stepped(`main's forced floor moved ${up ? "up" : "down"} ${Math.abs(f.shiftMb)} MB from its early and late levels (drift-reads-the-forced-floor). The step is in the readings above. Find what ${up ? "grew and fix it" : "shrank"}, or, when it is an intended cost or the runners moved, re-derive CI_FLOOR_MB in scripts/scale-budget.mjs from main's own readings after the step (node scripts/scale-readings.mjs --since <after the step>).`);
  }
  // peak-follows-main: the judged peak's level, the same way (main stepped 328 → 333 on 2026-12-06 unnoticed).
  // drift-window-clears-after-a-fix: the last DRIFT_HOURS of readings, at least DRIFT_MIN_READINGS, at most DRIFT_WINDOW.
  const p = peakDriftVerdict(read);
  console.log(`main's last ${p.readings} judged peaks (since ${p.from ?? "-"}; the last ${DRIFT_HOURS} h, at least ${DRIFT_MIN_READINGS}, at most ${DRIFT_WINDOW}): median ${p.medianMb} MB, CI_PEAK_P50_MB ${p.p50Mb} (${p.shiftMb >= 0 ? "+" : ""}${p.shiftMb}, limit ±${p.limitMb})${p.readings < DRIFT_MIN_READINGS ? `; fewer than ${DRIFT_MIN_READINGS}: no verdict` : ""}`);
  if (p.over) {
    await stepped(`main's test:scale judged peak moved ${p.shiftMb > 0 ? "up" : "down"} ${Math.abs(p.shiftMb)} MB from the budget's median (peak-follows-main). Find what ${p.shiftMb > 0 ? "grew and fix it" : "shrank"}, or, when it is an intended cost, re-derive CI_PEAK_P50_MB and its fixtures (tests/fixtures/ci-judged-peak.txt, ci-peak-rss.txt) in scripts/scale-budget.mjs. Cross-runner level alone can read this: a release confirms with a same-runner paired probe first (node scripts/scale-probe.mjs --release-check).`);
  }
} else {
  for (const r of all) console.log(`${r.at} ${r.sha} idle ${r.idleMb} MB${"floorMb" in r ? ` floor ${r.floorMb ?? "none"}` : ""}${"forcedFloorMb" in r ? ` forced floor ${r.forcedFloorMb ?? "none"}` : ""}${r.waitS ? ` late ${r.waitS} s` : ""} peak ${r.peakMb ?? "-"} MB [${r.image ?? "image unknown"}]${r.cpu ? ` (${r.cpu})` : ""}`);
  const mean = idle.reduce((n, x) => n + x, 0) / (idle.length || 1);
  const sd = Math.sqrt(idle.reduce((n, x) => n + (x - mean) ** 2, 0) / (idle.length || 1));
  // idle-floor-after-a-full-gc (report-only): how many readings carry a floor, and how often none landed (step 2's input).
  { const said = read.filter(r => "floorMb" in r); const floors = said.map(r => r.floorMb).filter(x => typeof x === "number");
    if (said.length) console.log(`idle floor: ${floors.length} of ${said.length} readings${floors.length ? `, median ${median(floors)} MB, robust SD ${robustSdMb(floors).toFixed(2)}` : ""}; no floor ${said.length - floors.length} (${Math.round((said.length - floors.length) / said.length * 100)} %)`); }
  // idle-floor-is-forced-once (report-only): its own numbers, never mixed with the natural floor's.
  { const said = read.filter(r => "forcedFloorMb" in r); const floors = said.map(r => r.forcedFloorMb).filter(x => typeof x === "number");
    if (said.length) console.log(`forced floor: ${floors.length} of ${said.length} readings${floors.length ? `, median ${median(floors)} MB, robust SD ${robustSdMb(floors).toFixed(2)}` : ""}`);
    for (const why of new Set(said.filter(r => r.forcedFloorMb === null).map(r => r.forcedFloorWhy ?? "no reason given"))) console.log(`  no forced floor, ${why}: ${said.filter(r => r.forcedFloorMb === null && (r.forcedFloorWhy ?? "no reason given") === why).length}`); }
  sayLate(all, "readings");
  console.log(`${idle.length} readings: median ${median(idle)} MB, SD ${sd.toFixed(2)}, spread above the median ${upperSpreadMb(idle).toFixed(2)}, robust SD ${robustSdMb(idle).toFixed(2)}, a ${DRIFT_WINDOW}-reading median's spread ${medianSpreadMb(idle, DRIFT_WINDOW).toFixed(2)} (now CI_IDLE_P50_MB ${CI_IDLE_P50_MB}, CI_IDLE_UPPER_SD_MB ${CI_IDLE_UPPER_SD_MB}, CI_IDLE_MIX_WINDOW_SD_MB ${CI_IDLE_MIX_WINDOW_SD_MB})`);
  // Per runner image (idle-is-judged-per-runner-image): an image with at least MIN_READINGS gets its own entry in CI_IDLE_IMAGES.
  const images = [...new Set(all.map(r => r.image))];
  for (const image of images) {
    const xs = all.filter(r => r.image === image).map(r => r.idleMb);
    console.log(`  runner image ${image ?? "unknown"}: ${xs.length} readings, median ${median(xs)} MB, robust SD ${robustSdMb(xs).toFixed(2)}${xs.length < MIN_READINGS ? " (fewer than MIN_READINGS: pooled only)" : ""}${CI_IDLE_IMAGES[image] ? ` (now ${JSON.stringify(CI_IDLE_IMAGES[image])})` : ""}`);
  }
  if (idle.length < MIN_READINGS) console.error(`fewer than MIN_READINGS (${MIN_READINGS}): not enough to derive a budget from`);
  if (process.argv.includes("--write")) {
    if (idle.length < MIN_READINGS) process.exitCode = 1;
    else { await writeFile("tests/fixtures/ci-idle-rss.txt", all.map(r => `${r.idleMb} ${r.image ?? "-"}`).join("\n") + "\n"); console.log("wrote tests/fixtures/ci-idle-rss.txt"); }
  }
}
