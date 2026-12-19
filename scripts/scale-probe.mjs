#!/usr/bin/env node
// confirm-drift-with-a-paired-probe, drift-is-judged-by-its-probe: start, find and judge the same-runner paired probe
// (.github/workflows/scale-probe.yml). Plain node and gh, no npm install. The decisions are pure, in
// scripts/scale-budget.mjs (probePair, probeVerdict, driftJudgement, releaseDriftDecision); this file only talks to GitHub.
//
//   node scripts/scale-probe.mjs --ensure --head <sha>
//     what main's scale-drift-probe job runs when scale-drift saw a step: reuse a probe for that head (or one still
//     running for an earlier commit of main), or start one; exit 0 with a "suspect, probe <url>" warning. Exit 1 only
//     when no probe could be had.
//   node scripts/scale-probe.mjs --judge --run <id>
//     what scale-drift-judge.yml runs when a probe finishes: driftJudgement on it. Green when it allows (cleared, or a
//     step down); red when it doesn't (confirmed, or unconfirmed). Opens or updates the drift alert issue on a confirmed
//     step either way, and closes it when a later commit of main clears. Probes of another base or off main: exit 0.
//   node scripts/scale-probe.mjs --release-check
//     what a release runs. main's newest finished scale-drift green with no step: exit 0. A step (its scale-drift-probe
//     ran) or a red one: reuse a probe of main's head itself (never an earlier commit's) or start one, wait up to --wait-min (default PROBE_WAIT_MIN,
//     45), and decide with the judge's verdict. Cleared or lower: exit 0. Confirmed, inconclusive, or no probe in
//     time: exit 3, with the reason.
//   node scripts/scale-probe.mjs --start [--base <ref>] [--head <sha>]    start one (head defaults to main's head)
//   node scripts/scale-probe.mjs --verdict --run <id>                     judge a finished one (exit 0 cleared, 1 confirmed, 2 otherwise)
//
// Starting a probe needs a token that may start workflows (actions: write: the releaser's, or scale-drift-probe's
// job token); the judge's needs issues: write; the probe itself runs on a read-only token.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PROBE_PAIRS, PROBE_WAIT_MIN, SCALE_PROBE_BASE, driftJudgement, probePair, probeVerdict, releaseDriftDecision } from "./scale-budget.mjs";

const exec = promisify(execFile);
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const has = name => process.argv.includes(`--${name}`);
// SCALE_PROBE_GH: another gh (tests point it at a fake); SCALE_PROBE_POLL_MS: how often a wait re-reads the run.
const GH = process.env.SCALE_PROBE_GH || "gh";
const POLL_MS = Number(process.env.SCALE_PROBE_POLL_MS || 60_000);
const WAIT_MS = Number(arg("wait-min", String(PROBE_WAIT_MIN))) * 60_000;
const WORKFLOW = "scale-probe.yml";

const gh = async (...args) => (await exec(GH, args, { maxBuffer: 256 * 1024 * 1024 })).stdout;
const api = async path => JSON.parse(await gh("api", path));
const repo = process.env.GITHUB_REPOSITORY || JSON.parse(await gh("repo", "view", "--json", "nameWithOwner")).nameWithOwner;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The run's title (run-name in the workflow): how a probe for one (base, head) is found again. */
const titleOf = (base, head) => `scale probe ${base} vs ${head}`;
const headOf = run => /^scale probe (\S+) vs (\S+)$/.exec(run.display_title ?? "")?.slice(1) ?? [null, null];
/** The drift alert: one open issue with this label, updated in place (drift-is-judged-by-its-probe). */
const ALERT_LABEL = "scale-drift";

/**
 * main's newest commit with a finished (not skipped) scale-drift: that run's conclusion, and whether it saw a step
 * (its scale-drift-probe job ran: scale-drift stays green on a step, drift-is-judged-by-its-probe).
 */
async function mainDrift() {
  for (const c of await api(`repos/${repo}/commits?sha=main&per_page=10`)) {
    const runs = (await api(`repos/${repo}/commits/${c.sha}/check-runs?check_name=scale-drift`)).check_runs ?? [];
    const done = runs.find(r => r.status === "completed" && r.conclusion !== "skipped");
    if (!done) continue;
    const probes = (await api(`repos/${repo}/commits/${c.sha}/check-runs?check_name=scale-drift-probe`)).check_runs ?? [];
    return { sha: c.sha, conclusion: done.conclusion, step: probes.some(r => r.conclusion !== "skipped") };
  }
  return { sha: null, conclusion: null, step: false };
}

/** `ancestor` is `head` or an earlier commit of it. */
async function isAncestor(ancestor, head) {
  if (ancestor === head) return true;
  const { status } = await api(`repos/${repo}/compare/${ancestor}...${head}`);
  return status === "ahead" || status === "identical";
}

/**
 * The probe that decides for main's scale-drift at `head` (--ensure): one for this very head (running or
 * finished, not cancelled), or one of SCALE_PROBE_BASE still running for an earlier commit of `head` (its verdict comes
 * within the hour, a push to main while it runs never starts another, and main's next push checks again). A finished
 * probe of an earlier commit is never reused: a step since it would pass unprobed. A release never uses this: it
 * takes only a probe of its exact head (--release-check), since no later push re-checks it.
 */
async function probeFor(head) {
  const exact = await findRun(SCALE_PROBE_BASE, head);
  if (exact) return exact;
  const runs = (await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=30`)).workflow_runs ?? [];
  for (const run of runs.filter(r => r.status !== "completed")) {
    const [base, h] = headOf(run);
    if (base === SCALE_PROBE_BASE && h && await isAncestor(h, head).catch(() => false)) return run;
  }
  return null;
}

/** The newest probe run for this pair that may still decide: in progress, or finished without being cancelled. */
async function findRun(base, head) {
  const runs = (await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=30`)).workflow_runs ?? [];
  return runs.find(r => r.display_title === titleOf(base, head) && r.conclusion !== "cancelled") ?? null;
}

async function start(base, head) {
  await gh("workflow", "run", WORKFLOW, "--repo", repo, "--ref", "main", "-f", `base=${base}`, "-f", `head=${head}`);
  // workflow_dispatch returns no run id: find it by its title.
  for (let i = 0; i < 10; i++) { const run = await findRun(base, head); if (run) return run; await sleep(Math.min(POLL_MS, 6_000)); }
  return null;
}

/** Every pair job's log, as its pair (null for a job that read no pair). */
async function pairsOf(runId) {
  const jobs = (await api(`repos/${repo}/actions/runs/${runId}/jobs?per_page=100`)).jobs ?? [];
  const out = [];
  for (const job of jobs.filter(j => /^pair\b/.test(j.name))) {
    const log = await gh("api", "--allow-escape-sequences", `repos/${repo}/actions/jobs/${job.id}/logs`).catch(() => "");
    out.push(probePair(log));
  }
  return out;
}

async function waitFor(run) {
  const deadline = Date.now() + WAIT_MS;
  while (run.status !== "completed") {
    if (Date.now() >= deadline) return { run, timedOut: true };
    await sleep(POLL_MS);
    run = await api(`repos/${repo}/actions/runs/${run.id}`);
  }
  return { run, timedOut: false };
}

function report(v) {
  console.log(`paired probe: ${v.state}; peak step ${v.peakStepMb ?? "-"} MB (limit ${v.peakLimitMb}), idle step ${v.idleStepMb ?? "-"} MB (limit ${v.idleLimitMb}), ${v.pairs} of ${PROBE_PAIRS} pairs`);
}

if (has("start")) {
  const base = arg("base", SCALE_PROBE_BASE);
  const head = arg("head", null) ?? (await api(`repos/${repo}/commits/main`)).sha;
  const run = await start(base, head);
  console.log(run ? `started ${run.html_url} (${titleOf(base, head)})` : `started ${titleOf(base, head)}; its run hasn't shown yet`);
} else if (has("verdict")) {
  const v = probeVerdict(await pairsOf(arg("run")));
  report(v);
  process.exitCode = v.state === "cleared" ? 0 : v.state === "confirmed" ? 1 : 2;
} else if (has("release-check")) {
  const drift = await mainDrift();
  let decision = releaseDriftDecision({ drift: drift.conclusion, step: drift.step });
  if (decision.probe) {
    console.log(`${decision.line} (${drift.sha?.slice(0, 8)})`);
    const head = (await api(`repos/${repo}/commits/main`)).sha;
    let probe;
    try {
      // Only a probe of this very head: one of an earlier commit would pass a step that landed after it. (--ensure may
      // reuse one still running, since main's next push checks again; a release gets no next push.)
      let run = await findRun(SCALE_PROBE_BASE, head);
      if (run) console.log(`reusing the probe ${run.html_url}`);
      else { run = await start(SCALE_PROBE_BASE, head); if (run) console.log(`started the probe ${run.html_url}; waiting up to ${WAIT_MS / 60_000} min`); }
      if (!run) probe = { state: "unavailable", why: "the probe's run never showed after starting it" };
      else {
        const { run: done, timedOut } = await waitFor(run);
        if (timedOut) probe = { state: "unavailable", why: `the probe didn't finish within ${WAIT_MS / 60_000} min (${done.html_url}; it keeps running, and rerunning the release reuses it)` };
        else { probe = probeVerdict(await pairsOf(done.id)); report(probe); }
      }
    } catch (e) {
      probe = { state: "unavailable", why: `the probe couldn't start or be read (${String(e?.message ?? e).split("\n")[0]})` };
    }
    decision = releaseDriftDecision({ drift: drift.conclusion, step: drift.step, probe });
  }
  console.log(decision.line);
  process.exitCode = decision.allow ? 0 : 3;
} else if (has("ensure")) {
  const head = arg("head", null);
  let run = null, why = "";
  try {
    if (!head) throw new Error("--ensure needs --head <sha>");
    run = await probeFor(head);
    if (run) console.log(`reusing the probe ${run.html_url} (${run.display_title})`);
    else run = await start(SCALE_PROBE_BASE, head);
    if (!run) why = "its run never showed after starting it";
  } catch (e) { why = [String(e?.message ?? e).split("\n")[0], String(e?.stderr ?? "").trim().split("\n")[0]].filter(Boolean).join(": "); }
  if (run) console.log(`::warning title=scale-drift suspect::main's test:scale level moved past the drift limit. Suspect until the same-runner paired probe decides (scale-drift-judge.yml judges it when it finishes): probe ${run.html_url}`);
  else { console.log(`::error::scale-drift saw a step and couldn't get a paired probe for ${head}: ${why}`); process.exitCode = 1; }
} else if (has("judge")) {
  const run = await api(`repos/${repo}/actions/runs/${arg("run")}`);
  const [base, head] = headOf(run);
  const onMain = base === SCALE_PROBE_BASE && head && await isAncestor(head, (await api(`repos/${repo}/commits/main`)).sha).catch(() => false);
  if (!onMain) console.log(`${run.display_title}: not a drift probe (main against ${SCALE_PROBE_BASE}), nothing to judge`);
  else {
    const probe = run.conclusion === "cancelled" ? { state: "unavailable", why: `the probe was cancelled (${run.html_url})` } : probeVerdict(await pairsOf(run.id));
    if (probe.state !== "unavailable") report(probe);
    const j = driftJudgement(probe);
    const [open] = await api(`repos/${repo}/issues?labels=${ALERT_LABEL}&state=open&per_page=1`);
    if (j.alert) {
      const title = j.alert === "up" ? `Scale drift: main stepped up from ${SCALE_PROBE_BASE}` : `Scale drift: main stepped down from ${SCALE_PROBE_BASE}; re-derive the budget`;
      const body = `${j.line}\n\nProbe: ${run.html_url} (main at ${head}).\n\n<!-- scale-drift-head: ${head} -->`;
      if (open) await gh("api", "-X", "PATCH", `repos/${repo}/issues/${open.number}`, "-f", `title=${title}`, "-f", `body=${body}`);
      else await gh("api", "-X", "POST", `repos/${repo}/issues`, "-f", `title=${title}`, "-f", `body=${body}`, "-f", `labels[]=${ALERT_LABEL}`);
      console.log(`${open ? "updated" : "opened"} the drift alert: ${title}`);
    } else if (open && j.state === "cleared") {
      // Only a later commit of main than the one the alert names clears it: an older probe finishing late never does.
      const alerted = /scale-drift-head: (\S+)/.exec(open.body ?? "")?.[1];
      if (alerted && alerted !== head && await isAncestor(alerted, head).catch(() => false)) {
        await gh("api", "-X", "POST", `repos/${repo}/issues/${open.number}/comments`, "-f", `body=Cleared: ${j.line} (${run.html_url}, main at ${head}).`);
        await gh("api", "-X", "PATCH", `repos/${repo}/issues/${open.number}`, "-f", "state=closed");
        console.log(`closed the drift alert #${open.number}`);
      }
    }
    console.log(`${j.allow ? "" : "::error::"}scale-drift on ${head.slice(0, 8)}: ${j.line}`);
    process.exitCode = j.allow ? 0 : 1;
  }
} else {
  console.error("usage: scale-probe.mjs --ensure --head <sha> | --judge --run <id> | --release-check | --start [--base <ref>] [--head <sha>] | --verdict --run <id>");
  process.exitCode = 2;
}
