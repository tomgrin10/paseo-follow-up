import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Deployments } from "../server/deployments";
import { DeployHealth, DeployHealthStore, SHOW_AFTER_MS, UNSEEN_MS } from "../server/deploy-health";
import { deployWaits } from "../shared/deploy-wait";
import { taskDue } from "../shared/task-due";
import { taskSchedule } from "../shared/task-trigger";
import { tasksFor } from "../server/tasks";
import { listForm } from "../shared/list";
import { alertSchema } from "../shared/alerts";
import type { DeployConfig } from "../shared/pr-workflow";
import { clock, pr, snapshot, workspace } from "./fixtures";
import { SHOP_DEPLOY, shopService } from "./support/shop-deploy";
import { tempDir, testStore } from "./support/store-temp-dir";

/**
 * a-deploy-check-that-cant-work-says-so. A configured role without a Cloud Run service failed the whole check for days,
 * and the only sign was "unknown" on each PR: tasks waiting for a deploy never came due and nobody was told why.
 * Every name here is invented.
 */
const REPO = "acme/parcel-tracker", KEY = `${REPO}#1`, HOUR = 3_600_000;
const merged = "a".repeat(40);

function check(running: string[], config: DeployConfig = SHOP_DEPLOY) {
  let up = true, now = clock; const reads: string[] = [];
  const request = (async (input: unknown) => {
    const url = String(input); reads.push(url);
    if (!up) return { ok: false, status: 500, text: async () => "" };
    const body = url.includes("/services?") ? { items: running.map(shopService) }
      : url.includes("/revisions/") ? { spec: { containers: [{ name: "app", image: `us-central1-docker.pkg.dev/acme-prod/shop-images/shop-api@sha256:${"1".repeat(64)}` }] }, status: { conditions: [{ type: "Ready", status: "True" }] } }
        : url.includes("/manifests/") ? { config: { digest: `sha256:${"3".repeat(64)}` } } : { config: { Labels: { "org.opencontainers.image.revision": merged } } };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  }) as never;
  const d = new Deployments(async () => "token", request, () => now, { rest: async () => ({ status: "identical" }) }, repo => repo === REPO ? config : undefined);
  return { d, reads, down: () => { up = false; }, heal: () => { up = true; running = [...config.roles]; }, wait: (ms: number) => { now += ms; } };
}
const mergedPr = () => pr({ repo: REPO, key: KEY, snapshot: snapshot({ state: "MERGED", mergeCommit: merged, mergedAt: new Date(clock - HOUR).toISOString() }) });
const task = (patch: object = {}) => ({ id: "verify", title: "Check the invented export", status: "waiting" as const, afterPrs: [KEY], enable_follow_up: true, revision: 0, evidence: "", ...patch });

test("a role with no service is named, and part of the roles never counts as deployed", async () => {
  const c = check(["api"]);
  const seen = (await c.d.observe([mergedPr()])).get(KEY)!;
  assert.equal(seen.state, "unknown", "the one role that runs it doesn't make it deployed");
  assert.equal(seen.failing, "no Cloud Run service for site, jobs");
  assert.match(seen.evidence, /no Cloud Run service for site, jobs/);
  assert.match(seen.evidence, /set_pr_workflow/, "says where the roles are changed");
  assert.doesNotMatch(seen.evidence, /gcloud\/gh access/, "a missing service isn't an access problem");
  c.heal(); c.wait(61_000);
  const ok = (await c.d.observe([mergedPr()])).get(KEY)!;
  assert.equal(ok.state, "deployed"); assert.equal(ok.failing, undefined);
});
test("a long list of missing roles stays short", async () => {
  const roles = Array.from({ length: 9 }, (_, i) => `part-${i}x`);
  const c = check(["other"], { ...SHOP_DEPLOY, roles });
  assert.equal((await c.d.observe([mergedPr()])).get(KEY)!.failing, "no Cloud Run service for part-0x, part-1x, part-2x, part-3x, part-4x and 4 more");
});
test("a waiting task's row says the check isn't working, with and without a deploy trigger, and never comes due on it", async () => {
  const c = check(["api"]); const p = mergedPr();
  p.snapshot!.deployment = (await c.d.observe([p])).get(KEY)!;
  const w = workspace({ prs: [p], obligations: [task(), task({ id: "timed", trigger: { event: "deploy", delayDays: 0 } })] as never });
  const words = "Deploy check isn't working: no Cloud Run service for site, jobs";
  const due = taskDue(w.obligations[0]!, w, clock)!;
  assert.equal(due.label, words); assert.equal(due.due, false);
  assert.deepEqual(taskSchedule(w.obligations[1]!, w, clock), { ready: false, dueAt: null, label: words });
  assert.equal(tasksFor(w, clock).filter(t => t.kind === "obligation").length, 0);
  assert.equal(taskDue(w.obligations[0]!, listForm(w) as never, clock)!.label, words, "the list every screen draws says it too");
  // Waiting for a merge needs no deploy check.
  assert.equal(taskDue(task({ dependencyStage: "merged" }) as never, w, clock)!.due, true);
});
test("a PR already seen deployed keeps its task due when a later read fails; only one that isn't gives the reason", () => {
  const failing = { state: "unknown" as const, environment: "production", commits: [], evidence: "", failing: "read timed out", observedAt: new Date(clock).toISOString() };
  const seen = new Date(clock - 2 * HOUR).toISOString();
  const anchored = mergedPr(); anchored.snapshot!.deployment = { ...failing }; anchored.deploymentAnchor = { mergeCommit: merged, at: seen };
  const other = pr({ repo: "example/lamp", key: "example/lamp#2", number: 2, snapshot: { ...mergedPr().snapshot!, deployment: { ...failing, failing: "no Cloud Run service for jobs" } } });
  const one = workspace({ prs: [anchored], obligations: [task(), task({ id: "timed", trigger: { event: "deploy", delayDays: 0 } })] as never });
  assert.deepEqual(taskSchedule(one.obligations[1]!, one, clock), { ready: true, dueAt: seen, label: "After deploy" });
  const due = taskDue(one.obligations[0]!, one, clock)!;
  assert.equal(due.due, true); assert.equal(due.dueAt, seen); assert.doesNotMatch(due.label, /isn't working/);
  // The other PR isn't deployed yet: the task waits, and the reason is that PR's.
  const afterPrs = [KEY, other.key], words = "Deploy check isn't working: no Cloud Run service for jobs";
  const two = workspace({ prs: [anchored, other], obligations: [task({ afterPrs }), task({ id: "timed", afterPrs, trigger: { event: "deploy", delayDays: 0 } })] as never });
  assert.deepEqual(taskSchedule(two.obligations[1]!, two, clock), { ready: false, dueAt: null, label: words });
  assert.equal(taskDue(two.obligations[0]!, two, clock)!.label, words); assert.equal(taskDue(two.obligations[0]!, two, clock)!.due, false);
});
test("the check's fault is known before any PR merged, and asked again only as often as the check itself reads", async () => {
  const c = check(["api"]);
  assert.equal(c.d.known(REPO), null, "never read: Settings claims nothing");
  assert.equal(await c.d.problem("example/other"), null, "no deploy check: no fault");
  assert.equal(await c.d.problem(REPO), "no Cloud Run service for site, jobs");
  assert.equal(c.d.known(REPO), "no Cloud Run service for site, jobs", "Settings and pr_workflow say it without a read of their own");
  const n = c.reads.length; await c.d.problem(REPO); assert.equal(c.reads.length, n, "the failed read rests");
  c.heal(); c.wait(61_000); await c.d.observe([mergedPr()]);
  assert.equal(await c.d.problem(REPO), null); assert.equal(c.d.known(REPO), null);
});
test("which repositories a task waits on for a deploy", () => {
  const w = workspace({ prs: [pr({ repo: REPO, key: KEY }), pr({ key: "example/app#2", number: 2 }), pr({ key: "example/shut#3", repo: "example/shut", number: 3, snapshot: snapshot({ state: "CLOSED" }) })] });
  const waits = (patch: object) => deployWaits(task({ afterPrs: w.prs.map(p => p.key), ...patch }) as never, w);
  assert.deepEqual(waits({}), [REPO, "example/app"], "the default stage is deployed; a closed PR never deploys");
  assert.deepEqual(waits({ trigger: { event: "deploy", delayDays: 0 } }), [REPO, "example/app"]);
  for (const patch of [{ dependencyStage: "merged" }, { trigger: { event: "merge", delayDays: 0 } }, { status: "done" }, { afterPrs: [] }]) assert.deepEqual(waits(patch), []);
});

async function health(t: import("node:test").TestContext) {
  const dir = await tempDir(t, "deploy-health-"); let now = clock, changes = 0;
  const configs: Record<string, DeployConfig | undefined> = { [REPO]: SHOP_DEPLOY, "acme/lamp": { ...SHOP_DEPLOY, gcpProject: "acme-lamps" } };
  const open = () => new DeployHealth({ store: testStore(DeployHealthStore, dir), configFor: repo => configs[repo], now: () => now, onChange: () => { changes++; } });
  return { dir, configs, open, h: open(), wait: (ms: number) => { now += ms; }, changes: () => changes };
}
/** The check read again every 10 minutes for `ms`, still failing. */
async function failing(x: Awaited<ReturnType<typeof health>>, ms: number, repos = [REPO], reason = "no Cloud Run service for site") {
  for (let at = 0; at <= ms; at += 600_000) { for (const repo of repos) await x.h.read(repo, reason); x.wait(600_000); }
}
test("a check that stays broken is one Home row for every repository, after a while, across reloads", async t => {
  const x = await health(t);
  await failing(x, HOUR);
  assert.equal(await x.h.row(), null, "an outage of an hour isn't the developer's");
  x.h = x.open(); // a plugin reload starts a new worker
  await failing(x, SHOW_AFTER_MS, [REPO, "acme/lamp"]);
  const row = alertSchema.parse(await x.h.row());
  assert.equal(row.title, "The deploy check isn't working");
  assert.match(row.detail!, /acme\/parcel-tracker: no Cloud Run service for site/); assert.match(row.detail!, /acme\/lamp: no Cloud Run service for site/);
  assert.match(row.detail!, /stay waiting/);
  assert.equal(row.since, new Date(clock).toISOString(), "since the first failure, before the reload");
  assert.ok(x.changes() >= 1, "Home hears when the row appears");
  assert.doesNotMatch(await readFile(join(x.dir, "deploy-check.json"), "utf8"), /acme-prod|acme-lamps/, "the file keeps no project name");
});
test("one good read, a changed configuration or a long silence ends it", async t => {
  const x = await health(t);
  await failing(x, SHOW_AFTER_MS); assert.ok(await x.h.row());
  await x.h.read(REPO, null); assert.equal(await x.h.row(), null, "it works again");
  await failing(x, SHOW_AFTER_MS); assert.ok(await x.h.row());
  x.configs[REPO] = { ...SHOP_DEPLOY, roles: ["api"] }; assert.equal(await x.h.row(), null, "the roles were changed: judged afresh");
  await failing(x, SHOW_AFTER_MS); assert.ok(await x.h.row());
  x.configs[REPO] = undefined; assert.equal(await x.h.row(), null, "the check was removed");
  x.configs[REPO] = SHOP_DEPLOY; await failing(x, SHOW_AFTER_MS);
  x.wait(UNSEEN_MS); assert.equal(await x.h.row(), null, "nothing read it lately: nothing is claimed");
  await x.h.read(REPO, "read timed out"); assert.equal(await x.h.row(), null, "and the count starts again");
});
test("its x hides it until it works again and breaks again, with Undo", async t => {
  const x = await health(t);
  await failing(x, SHOW_AFTER_MS);
  await x.h.remove(); assert.equal(await x.h.row(), null);
  await x.h.remove(true); assert.ok(await x.h.row(), "Undo");
  await x.h.remove(); await failing(x, HOUR, [REPO], "read timed out");
  assert.equal(await x.h.row(), null, "another reason for the same break doesn't bring it back");
  await x.h.read(REPO, null); await failing(x, SHOW_AFTER_MS); assert.ok(await x.h.row(), "a new break does");
  await assert.rejects(x.h.remove(true), /isn't removed/);
});
test("its x lasts over a gap with no reads (a laptop that slept), until the configuration changes", async t => {
  const x = await health(t);
  await failing(x, SHOW_AFTER_MS); await x.h.remove();
  x.wait(5 * HOUR); await failing(x, SHOW_AFTER_MS + HOUR);
  assert.equal(await x.h.row(), null, "the same break after the gap");
  await x.h.remove(true); assert.ok(await x.h.row(), "it was only hidden");
  await x.h.remove(); x.configs[REPO] = { ...SHOP_DEPLOY, roles: ["api"] };
  await failing(x, SHOW_AFTER_MS); assert.ok(await x.h.row(), "changed roles are judged afresh");
});
