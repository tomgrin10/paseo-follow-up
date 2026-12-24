import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { SCALE_PROBE_BASE } from "../scripts/scale-budget.mjs";
import { fileTempDir } from "./support/store-temp-dir";

// every-finished-probe-is-judged (2026-12-23): GitHub starts no workflow from an event a job's own token caused, but a
// dispatch. The judge listened to workflow_run, so the 15 probes main had started itself were never judged, and round 2
// never came. Run ids and shas here are invented.
const workflow = async (name: string) => (await readFile(`.github/workflows/${name}`, "utf8")).replace(/^ *#.*\n/gm, "");
const HEAD = `c0ffee${"0".repeat(33)}2`;

test("the judge is reached by a dispatch from the probe's own last job, never by workflow_run", async () => {
  const judge = await workflow("scale-drift-judge.yml"), probe = await workflow("scale-probe.yml");
  const on = /^on:\n((?: .*\n)+)/m.exec(judge)![1]!;
  assert.deepEqual([...on.matchAll(/^ {2}(\w+):/gm)].map(m => m[1]), ["workflow_dispatch"], "one way in: a second one would judge a release's probe twice");
  assert.match(on, /run:\n {8}description: .*\n {8}required: true\n {8}type: string\n/);
  assert.match(judge, /^ {2}judge:\n {4}if: \$\{\{ github\.ref == 'refs\/heads\/main' \}\}\n/m, "only main's own judge may write the alert");
  const [pairs, last] = probe.split("\n  judge:\n") as [string, string];
  assert.match(last, /^ {4}needs: pair\n {4}if: \$\{\{ always\(\) \}\}\n/, "a failed or cancelled probe is judged too");
  assert.match(last, /permissions:\n {6}actions: write\n {4}steps:/, "it may start a workflow, and nothing else");
  assert.doesNotMatch(last, /uses:|checkout|inputs\.|secrets\./, "it checks out nothing and reads no input");
  assert.match(probe, /^permissions:\n {2}contents: read\n\n/m); assert.doesNotMatch(pairs, /: write/, "the jobs that run the trees stay read-only");
});

/**
 * The last job's script, run as the runner would, against a gh that refuses `failures` times first. The token and gh's
 * config are stand-ins, so not even a real gh could sign in (tests/bash-reads-no-profile.test.ts says how one ran here).
 */
async function lastJob(failures: number, env: Record<string, string> = {}) {
  const dir = fileTempDir("judge-dispatch-"), calls = join(dir, "calls");
  await writeFile(calls, "");
  await writeFile(join(dir, "gh"), `#!/bin/sh\necho "$@" >> "${calls}"\n[ "$(wc -l < "${calls}")" -gt ${failures} ]\n`); await chmod(join(dir, "gh"), 0o755);
  const last = (await workflow("scale-probe.yml")).split("\n  judge:\n")[1]!;
  const script = /run: \|\n((?: {10}.*\n?)+)/.exec(last)![1]!.replace(/^ {10}/gm, "");
  const r = spawnSync("bash", ["--norc", "-e", "-c", script], { encoding: "utf8", timeout: 30_000, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: "acme/app", GITHUB_RUN_ID: "77", RETRY_S: "0", GH_TOKEN: "stand-in", GITHUB_TOKEN: "stand-in", GH_CONFIG_DIR: fileTempDir("judge-gh-config-"), ...env } });
  return { status: r.status, out: r.stdout + r.stderr, calls: (await readFile(calls, "utf8")).trim().split("\n") };
}
test("the last job starts the judge once with its own run id, tries again when GitHub refuses, and goes red when it can't", async () => {
  const call = "workflow run scale-drift-judge.yml --repo acme/app --ref main -f run=77";
  const ok = await lastJob(0); assert.equal(ok.status, 0, ok.out); assert.deepEqual(ok.calls, [call]);
  const second = await lastJob(1); assert.equal(second.status, 0, second.out); assert.deepEqual(second.calls, [call, call]);
  const never = await lastJob(9); assert.equal(never.status, 1); assert.equal(never.calls.length, 3); assert.match(never.out, /::error::.*nobody judges this probe/);
});

test("the last job's script runs the test's gh, whatever the developer's .bashrc puts first", async () => {
  const home = fileTempDir("judge-home-"), other = join(home, "bin"), used = join(home, "used");
  await mkdir(other); await writeFile(join(other, "gh"), `#!/bin/sh\necho "$@" >> "${used}"\nexit 1\n`); await chmod(join(other, "gh"), 0o755);
  await writeFile(join(home, ".bashrc"), `export PATH="${other}:$PATH"\n`);
  const r = await lastJob(0, { HOME: home, SHLVL: "0" });
  assert.equal(await readFile(used, "utf8").catch(() => ""), "", "the other gh ran");
  assert.equal(r.status, 0, r.out); assert.equal(r.calls.length, 1);
});

/**
 * A gh with one probe run, still finishing for its first `busy` reads. The judge's wait is long beside the reads, so a busy
 * machine never cuts one short; only a run that never finishes takes a short one (`minuteMs`).
 */
async function judge(o: { busy: number; minuteMs?: number; id?: string; path?: string; conclusion?: string }) {
  const dir = fileTempDir("judge-run-"), reads = join(dir, "reads"), gh = join(dir, "gh"), output = join(dir, "output");
  const line = (mb: number) => `scale-diag ${JSON.stringify({ judgedPeakMb: 230, idleMedianMb: mb + 25, idleInPhase: true, forcedFloorMb: mb, idleWaitS: 0 })}`;
  const log = `PROBE-TREE base\n${line(200)}\nPROBE-TREE head\n${line(203)}`;
  await writeFile(reads, ""); await writeFile(output, "");
  await writeFile(gh, `#!/usr/bin/env node
const fs = require("fs"); const p = process.argv.at(-1); const out = x => process.stdout.write(typeof x === "string" ? x : JSON.stringify(x));
const done = () => fs.readFileSync(${JSON.stringify(reads)}, "utf8").length > ${o.busy};
const run = () => ({ id: 77, path: ${JSON.stringify(o.path ?? ".github/workflows/scale-probe.yml")}, status: done() ? "completed" : "in_progress", conclusion: done() ? ${JSON.stringify(o.conclusion ?? "success")} : null, created_at: "2026-01-05T00:00:00Z", html_url: "https://github.com/acme/app/actions/runs/77", display_title: "scale probe ${SCALE_PROBE_BASE} vs ${HEAD} [ensure]" });
if (/runs\\/77$/.test(p)) { fs.appendFileSync(${JSON.stringify(reads)}, "."); out(run()); }
else if (/commits\\/main$/.test(p)) out({ sha: ${JSON.stringify(HEAD)} });
else if (/scale-probe.yml\\/runs/.test(p)) out({ workflow_runs: [run()] });
else if (/runs\\/77\\/jobs/.test(p)) out({ jobs: [...[1, 2, 3, 4].map(n => ({ id: n, name: "pair (" + n + ")", status: "completed", started_at: "2026-01-05T00:00:00Z" })), { id: 5, name: "judge", status: "completed" }] });
else if (/jobs\\/\\d\\/logs$/.test(p)) out(${JSON.stringify(log)});
else if (/issues\\?labels=/.test(p)) out([]);
else { process.stderr.write("fake gh: unexpected " + process.argv.slice(2).join(" ")); process.exit(1); }
`); await chmod(gh, 0o755);
  const r = spawnSync(process.execPath, ["scripts/scale-probe.mjs", "--judge", "--run", o.id ?? "77"], { encoding: "utf8", timeout: 30_000, env: { ...process.env, GH_TOKEN: "", GITHUB_REPOSITORY: "acme/app", GITHUB_OUTPUT: output, SCALE_PROBE_GH: gh, SCALE_PROBE_POLL_MS: "1", SCALE_PROBE_MINUTE_MS: String(o.minuteMs ?? 5_000) } });
  return { status: r.status, out: r.stdout + r.stderr, output: (await readFile(output, "utf8")).trim(), reads: (await readFile(reads, "utf8")).length };
}
test("the judge waits for the probe that started it, then asks for the next round", async () => {
  const r = await judge({ busy: 2 });
  assert.equal(r.status, 0, r.out); assert.equal(r.output, `head=${HEAD}\nround=2`, `not taken for a round still running: ${r.out}`);
  const cancelled = await judge({ busy: 1, conclusion: "cancelled" });
  assert.equal(cancelled.status, 1); assert.match(cancelled.out, /the probe was cancelled/); assert.equal(cancelled.output, "");
  const stuck = await judge({ busy: 1e6, minuteMs: 50 });
  assert.equal(stuck.status, 1); assert.match(stuck.out, /::error::.*runs\/77 is still running.*scale-drift-judge\.yml .*run=77/); assert.equal(stuck.output, "");
});

test("the judge takes a run id of a scale probe, and nothing else", async () => {
  for (const id of ["", "77/jobs", "../77", "main", "7 7"]) { const r = await judge({ busy: 0, id }); assert.equal(r.status, 2, id + r.out); assert.equal(r.reads, 0, `${id}: nothing is read`); }
  const other = await judge({ busy: 0, path: ".github/workflows/ci.yml" });
  assert.equal(other.status, 2); assert.match(other.out, /not a scale probe/); assert.equal(other.output, "");
});
