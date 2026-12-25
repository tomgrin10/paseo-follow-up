import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { latestChecks } from "../shared/latest-checks";
import { parsePr, Github } from "../server/github";
import { factsOf, parsePrNode } from "../server/pr-inbox";
import { watchVerdict, type CheckWatch, type WatchedPr } from "../shared/check-watch";
import type { RepoQueue } from "../shared/merge-queue";
import { checkedApi } from "./support/checked-graphql";

// Invariant 497 (`superseded-runs-never-decide`), its other half: two workflows with a job of the same name are two
// checks. A pass of one hid the other's failure, so a wait said "all checks passed" on a head with a failed job.
// Every repository, check name and number here is invented.

const HEAD = "b1c2d3e4f5061728394a5b6c7d8e9f0012345678";
const AT = "2026-03-02T10:05:00Z";
type Run = Record<string, unknown> & { name: string; databaseId: number };
const run = (databaseId: number, workflow: number, conclusion: string | null, extra: object = {}): Run => ({
  name: "unit", databaseId, status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, startedAt: "2026-03-02T10:00:05Z",
  checkSuite: { app: { databaseId: 11 }, workflowRun: { databaseId: databaseId * 10, workflow: { databaseId: workflow } } }, ...extra,
});
const byApp = (databaseId: number, app: number, conclusion: string, extra: object = {}): Run => run(databaseId, 0, conclusion, { checkSuite: { app: { databaseId: app }, workflowRun: null }, ...extra });
const node = (runs: Run[]) => ({
  number: 52, title: "Add the export button", url: "https://github.com/acme/app/pull/52", state: "OPEN", updatedAt: AT,
  headRefOid: HEAD, headRefName: "export", baseRefName: "main", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "",
  isInMergeQueue: false, autoMergeRequest: null, mergeCommit: null, mergedAt: null, author: { login: "alice" },
  reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] }, latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] },
  reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] }, repository: { nameWithOwner: "acme/app" },
  commits: { nodes: [{ commit: { oid: HEAD, committedDate: "2026-03-02T10:00:00Z", statusCheckRollup: { contexts: {
    totalCount: runs.length, pageInfo: { hasNextPage: false }, nodes: runs.map(r => ({ __typename: "CheckRun", ...r })),
  } } } }] },
});
const watch = { id: "w1", agentId: "agent-1", workspaceId: "ws-1", prKey: "acme/app#52", url: "", createdAt: "2026-03-02T10:00:00Z", until: "2026-03-02T11:00:00Z", answering: false, runningHead: HEAD } as CheckWatch;
const waited = (runs: Run[], required: string[]) => {
  const snapshot = parsePr(node(runs), "main", AT, required);
  return { snapshot, verdict: watchVerdict(watch, { key: "acme/app#52", repo: "acme/app", number: 52, error: null, snapshot } as WatchedPr, Date.parse("2026-03-02T10:20:00Z")) };
};
const bothWays = (a: Run, b: Run) => [[a, b], [b, a]];

test("a job's failure is never hidden by another workflow's job of the same name, required or not, in any order", () => {
  for (const required of [[], ["unit"]]) for (const runs of [...bothWays(run(201, 31, "FAILURE"), run(202, 32, "SUCCESS")), ...bothWays(run(201, 31, "SUCCESS"), run(202, 32, "FAILURE"))]) {
    const { snapshot, verdict } = waited(runs, required);
    assert.deepEqual([...snapshot.failedChecks, ...snapshot.otherFailedChecks ?? []], ["unit"]);
    assert.equal(verdict.fire?.kind, "failed");
    const row = parsePrNode(node(runs), ["alice"], new Set())!;
    assert.deepEqual([row.checks.state, row.checks.failed, row.checks.passed], ["failed", 1, 1]);
    const facts = factsOf(node(runs));
    assert.deepEqual(facts.checks.map(c => c.state).sort(), ["failed", "passed"]);
    assert.equal(facts.checksTotal, 2);
  }
});

test("a wait goes on while another workflow's job of the same name still runs", () => {
  for (const runs of bothWays(run(201, 31, null), run(202, 32, "SUCCESS"))) {
    const { snapshot, verdict } = waited(runs, ["unit"]);
    assert.equal(snapshot.checksPending, true);
    assert.equal(verdict.fire, null);
  }
});

test("a newer run of the same workflow still replaces the older one", () => {
  for (const runs of bothWays(run(201, 31, "FAILURE"), run(202, 31, "SUCCESS"))) {
    const { snapshot, verdict } = waited(runs, ["unit"]);
    assert.deepEqual(snapshot.failedChecks, []);
    assert.equal(verdict.fire?.kind, "passed");
  }
});

test("outside Actions, two apps' checks of one name are two checks, and one app's newer run replaces its older", () => {
  assert.equal(latestChecks([byApp(201, 21, "FAILURE"), byApp(202, 22, "SUCCESS")]).length, 2);
  assert.deepEqual(latestChecks([byApp(201, 21, "FAILURE"), byApp(202, 21, "SUCCESS")]).map(c => c.databaseId), [202]);
});

test("two workflows' checks of one name are named once: both failed, or one failed and one cancelled", () => {
  const both = waited([run(201, 31, "FAILURE"), run(202, 32, "FAILURE")], ["unit"]).snapshot;
  assert.deepEqual(both.failedChecks, ["unit"]);
  assert.deepEqual(waited([run(201, 31, "FAILURE"), run(202, 32, "FAILURE")], []).snapshot.otherFailedChecks, ["unit"]);
  const mixed = waited([run(201, 31, "FAILURE"), run(202, 32, "CANCELLED")], ["unit"]).snapshot;
  assert.deepEqual([mixed.failedChecks, mixed.cancelledChecks], [["unit"], undefined]);
});

test("a merge queue's own check is one check by its name: its newest run says the line, whatever posted it", () => {
  const queue: RepoQueue = { kind: "label", label: "merge", check: "acme-queue", from: "setting" };
  const said = [byApp(302, 22, "SUCCESS", { name: "acme-queue", title: "2nd in line" }), byApp(301, 21, "SUCCESS", { name: "acme-queue", title: "3rd in line" })];
  assert.equal(parsePr(node(said), "main", AT, [], queue).queueCheck?.title, "2nd in line");
  assert.equal(parsePrNode(node(said), ["alice"], new Set(), queue)!.queueCheck?.title, "2nd in line");
});

test("Rerun failed checks reruns a job whose name another workflow's passing job shares, and asks for workflows only then", async () => {
  const job = (id: number, name: string, conclusion: string) =>
    ({ id, name, status: "completed", conclusion, started_at: "2026-03-02T10:00:00Z", app: { id: 11, slug: "github-actions" }, details_url: `https://github.com/acme/app/actions/runs/${id}/job/${id * 10}`, check_suite: { id: id + 9000 } });
  const rerun = async (check_runs: object[], workflow_runs: object[]) => {
    const writes: string[] = [], reads: string[] = [];
    const api = checkedApi({ graphql: async () => ({}), rest: async (_repo: string, path: string) => { reads.push(path); return path.includes("/actions/runs") ? { workflow_runs } : { check_runs }; } });
    const out = await new Github(async args => { writes.push(args.at(-1)!); return ""; }, undefined, undefined, api as never).rerunFailed({ repo: "acme/app", number: 52 }, HEAD);
    return { reran: out.reran, writes, reads: reads.length };
  };
  const two = [job(71, "unit", "failure"), job(72, "unit", "success")];
  const of = (a: number, b: number) => [{ id: 71, check_suite_id: 9071, workflow_id: a }, { id: 72, check_suite_id: 9072, workflow_id: b }];
  assert.deepEqual(await rerun(two, of(31, 32)), { reran: ["unit"], writes: ["repos/acme/app/actions/runs/71/rerun-failed-jobs"], reads: 2 });
  assert.deepEqual(await rerun(two, of(31, 31)), { reran: [], writes: [], reads: 2 }, "the same workflow's newer run passed");
  assert.equal((await rerun([job(71, "unit", "failure"), job(72, "lint", "success")], [])).reads, 1);
});

test("every query that lists a head's check runs asks whose each one is", () => {
  const dir = new URL("../server/", import.meta.url);
  const lists = readdirSync(dir).filter(f => f.endsWith(".ts")).flatMap(f => [...readFileSync(new URL(f, dir), "utf8").matchAll(/on CheckRun ?\{[^\n]*?conclusion[^\n]*/g)].map(m => [f, m[0]] as const));
  assert.ok(lists.length >= 3);
  for (const [file, query] of lists) assert.ok(query.includes("${CHECK_SOURCE}"), `${file}: ${query.slice(0, 80)}`);
});
