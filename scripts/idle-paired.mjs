#!/usr/bin/env node
// idle-over-budget-is-paired: verify's idle median was over the budget (scale-check wrote the reading to the file named
// by SCALE_IDLE_PAIRED_FALLBACK instead of failing), so judge it again on this runner: build the PR's base next to
// the checkout and read idle on both trees, alternating (scale-budget.mjs idlePairOrder), then pairedIdleVerdict.
// Exit 0: the over-budget reading was this runner's level (head - base within PAIRED_IDLE_LIMIT_MB). Exit 1: a step,
// or too few in-phase pairs to tell (an over-budget reading never passes unconfirmed).
//
//   node scripts/idle-paired.mjs <reading.json>
//
// Base: the first parent of a merge (CI checks out a PR's merge ref, main + the PR, so its first parent is main as the
// merge saw it); otherwise the merge base with origin/main. Each tree runs its own scale-check with test:scale's idle
// arguments and no peak budget (one cold start: the idle window comes before the cold starts and reads the same).
import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { IDLE_PAIRS, PAIRED_IDLE_LIMIT_MB, idlePairOrder, pairedIdleVerdict, scaleDiagReadings } from "./scale-budget.mjs";

const exec = promisify(execFile);
const git = async (...args) => (await exec("git", args)).stdout.trim();
const first = JSON.parse(readFileSync(process.argv[2], "utf8"));

const parents = (await git("rev-list", "--parents", "-n", "1", "HEAD")).split(" ").slice(1);
const base = parents.length > 1 ? parents[0] : await git("merge-base", "origin/main", "HEAD");
const head = await git("rev-parse", "HEAD");
const baseDir = join(process.env.RUNNER_TEMP || tmpdir(), "idle-paired-base");
console.log(`idle-paired: verify read idle ${first.idleMb} MB${first.inPhase === false ? " (out of phase)" : ""}, over ${first.budgetMb} MB; reading base ${base.slice(0, 8)} against head ${head.slice(0, 8)} on this runner`);

const started = Date.now();
await git("worktree", "add", "--detach", baseDir, base);
await run("npm", ["ci", "--no-audit", "--no-fund"], baseDir);

// test:scale's arguments without the peak budget: its cold starts follow the idle window and don't change it.
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const args = pkg.scripts["test:scale"].replace(/^node scripts\/scale-check\.mjs\s*/, "").split(/\s+/);
const idleArgs = args.filter((a, i) => a !== "--rss-budget" && args[i - 1] !== "--rss-budget");

const readings = [{ tree: "head", idleMb: first.idleMb, inPhase: first.inPhase }];
for (const tree of idlePairOrder({ headInPhase: first.inPhase })) {
  console.log(`IDLE-PAIRED-TREE ${tree}`);
  const out = await run("node", ["scripts/scale-check.mjs", ...idleArgs, "--budgets-report-only"], tree === "base" ? baseDir : process.cwd(), true);
  const [r] = scaleDiagReadings(out);
  readings.push({ tree, idleMb: r?.idleMb ?? null, inPhase: r ? r.inPhase : false });
  console.log(`idle-paired: ${tree} read ${r ? `${r.idleMb} MB${r.inPhase === false ? " (out of phase)" : ""}` : "nothing (the run failed before judging)"}`);
}
const v = pairedIdleVerdict(readings);
const minutes = Math.round((Date.now() - started) / 60_000);
console.log(`idle-paired ${JSON.stringify({ base, head, readings, ...v, minutes })}`);
if (v.state === "noise") {
  console.log(`idle-paired: head - base ${v.stepMb >= 0 ? "+" : ""}${v.stepMb} MB over ${v.pairs} same-runner pairs (${v.diffsMb.join(", ")}), within ${PAIRED_IDLE_LIMIT_MB} MB: verify's ${first.idleMb} MB is this runner's level, not this change (${minutes} min)`);
} else if (v.state === "step") {
  console.error(`::error::Worker idle RSS median ${first.idleMb} MB, over ${first.budgetMb} MB, and this runner reads the PR ${v.stepMb} MB over its base (${v.diffsMb.join(", ")} MB over ${v.pairs} pairs), over ${PAIRED_IDLE_LIMIT_MB} MB: the change grew idle memory. Find what grew.`);
  process.exitCode = 1;
} else {
  console.error(`::error::Worker idle RSS median ${first.idleMb} MB, over ${first.budgetMb} MB, and the same-runner check read only ${v.pairs} of ${IDLE_PAIRS} in-phase pairs, so the over-budget reading stands. Rerun the job.`);
  process.exitCode = 1;
}

function run(cmd, argv, cwd, capture = false) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, argv, { cwd, stdio: ["ignore", capture ? "pipe" : "inherit", capture ? "pipe" : "inherit"], env: { ...process.env, SCALE_IDLE_PAIRED_FALLBACK: "" } });
    let out = "";
    if (capture) for (const s of [p.stdout, p.stderr]) s.on("data", d => { out += d; process.stdout.write(d); });
    p.on("error", reject);
    p.on("close", code => (capture || code === 0 ? resolve(out) : reject(new Error(`${cmd} ${argv.join(" ")} exited ${code} in ${cwd}`))));
  });
}
