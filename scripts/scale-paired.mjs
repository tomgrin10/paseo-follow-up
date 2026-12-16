#!/usr/bin/env node
// over-budget-is-paired: verify's test:scale read idle or peak over its budget (scale-check wrote the over-budget legs to
// the file SCALE_PAIRED_FALLBACK names instead of failing), so judge those legs once more on this runner: build the PR's
// base next to the checkout and read both trees, base, base, head (scale-budget.mjs pairOrder), then pairedVerdict per
// over-budget leg. One round, no retries. Exit 0: every over-budget leg read as this runner's level. Exit 1: a step, or
// too few pairs to tell (an over-budget reading never passes unconfirmed).
//
//   node scripts/scale-paired.mjs <reading.json>
//
// Base: scale-budget.mjs pairedBase (a PR's merge ref: its first parent; a push to main or release/**: the branch's tip
// before the push, the release's stable tag, or HEAD^; never HEAD itself, which fails the round). Each tree runs its own scale-check with test:scale's
// arguments; without the peak budget when only idle is judged (the cold starts follow the idle window and don't move it).
import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { budgetLine, pairedBase, pairOrder, pairedLine, pairedVerdict, scaleDiagReadings } from "./scale-budget.mjs";

const exec = promisify(execFile);
const git = async (...args) => (await exec("git", args)).stdout.trim();
const first = JSON.parse(readFileSync(process.argv[2], "utf8"));
const legs = Object.keys(first.legs);

const parents = (await git("rev-list", "--parents", "-n", "1", "HEAD")).split(" ").slice(1);
const head = await git("rev-parse", "HEAD");
const event = process.env.GITHUB_EVENT_NAME ?? ""; const ref = process.env.GITHUB_REF ?? "";
const before = process.env.PAIRED_BEFORE || null;
const beforeIsAncestor = !!before && !/^0+$/.test(before) && await exec("git", ["merge-base", "--is-ancestor", before, "HEAD"]).then(() => true, () => false);
const releaseTag = event === "push" && /^refs\/heads\/release\//.test(ref) ? await git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", "--exclude", "*-*", "HEAD^").then(t => git("rev-parse", `${t}^{commit}`), () => null) : null;
const mergeBase = event === "push" || parents.length > 1 ? null : await git("merge-base", "origin/main", "HEAD").catch(() => null);
const { base, from, error } = pairedBase({ event, ref, head, parents, before, beforeIsAncestor, releaseTag, mergeBase });
for (const leg of legs) console.log(budgetLine({ leg, ...first.legs[leg] }));
if (error) { console.error(`::error::${error}`); process.exit(1); }
const baseDir = join(process.env.RUNNER_TEMP || tmpdir(), "scale-paired-base");
console.log(`Reading base ${base.slice(0, 8)} (${from}) and this commit (${head.slice(0, 8)}) on this runner, once, for: ${legs.join(", ")}.`);

const started = Date.now();
await git("worktree", "add", "--detach", baseDir, base);
await run("npm", ["ci", "--no-audit", "--no-fund"], baseDir);

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const args = pkg.scripts["test:scale"].replace(/^node scripts\/scale-check\.mjs\s*/, "").split(/\s+/);
const runArgs = legs.includes("peak") ? args : args.filter((a, i) => a !== "--rss-budget" && args[i - 1] !== "--rss-budget");

// verify's own head reading is the first head; out of phase, it can't pair for idle, so a head run goes first.
const readings = [{ tree: "head", idleMb: first.idleMb, peakMb: first.peakMb, inPhase: first.inPhase }];
for (const tree of pairOrder({ headUsable: !(legs.includes("idle") && first.inPhase === false) })) {
  console.log(`SCALE-PAIRED-TREE ${tree}`);
  const out = await run("node", ["scripts/scale-check.mjs", ...runArgs, "--budgets-report-only"], tree === "base" ? baseDir : process.cwd(), true);
  const [r] = scaleDiagReadings(out);
  readings.push({ tree, idleMb: r?.idleMb ?? null, peakMb: r?.peakMb ?? null, inPhase: r ? r.inPhase : false });
}
const verdicts = legs.map(leg => pairedVerdict(readings, { leg }));
const minutes = Math.round((Date.now() - started) / 60_000);
console.log(`scale-paired ${JSON.stringify({ base, head, readings, verdicts, minutes })}`);
for (const v of verdicts) (v.over ? console.error : console.log)(`${v.over ? "::error::" : ""}${pairedLine(v)}`);
console.log(`The same-runner round took ${minutes} min.`);
if (verdicts.some(v => v.over)) process.exitCode = 1;

function run(cmd, argv, cwd, capture = false) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, argv, { cwd, stdio: ["ignore", capture ? "pipe" : "inherit", capture ? "pipe" : "inherit"], env: { ...process.env, SCALE_PAIRED_FALLBACK: "" } });
    let out = "";
    if (capture) for (const s of [p.stdout, p.stderr]) s.on("data", d => { out += d; process.stdout.write(d); });
    p.on("error", reject);
    p.on("close", code => (capture || code === 0 ? resolve(out) : reject(new Error(`${cmd} ${argv.join(" ")} exited ${code} in ${cwd}`))));
  });
}
