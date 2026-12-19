// A Follow-up "Add reviewers" card the developer clicked ends as "Reviewers requested", not "No longer needed · the PR
// moved on" (#312's critique: the chat's card said the PR moved on right after the click asked the reviewers). A card
// whose PR got reviewers some other way, or merged, still says the PR moved on. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { briefStep, collapsedLine, pickBrief, RESOLVED, type Brief } from "../shared/brief";
import { autoBrief, reviewersAskedOn } from "../server/inbox";
import { pr, snapshot, workspace } from "./fixtures";

const NOW = "2026-04-02T09:00:00.000Z";
const KEY = "example/app#57";
const card = (): Brief => briefStep(null, { type: "create", id: "brief:t1", turnId: "t1", flagged: true, seq: 1, questionIds: [],
  content: pickBrief({ reviewers: { prKey: KEY, url: null, names: ["dana", "eli"], repo: "example/app" } } as never) }, NOW).brief!;

test("the clicked PR's card ends as Reviewers requested", () => {
  const event = autoBrief({ type: "facts_live", live: [], requested: [KEY] });
  assert.deepEqual(event, { type: "fact_ended", kinds: ["reviewers", "review"], requested: [KEY] });
  const b = briefStep(card(), event!, NOW).brief!;
  assert.equal(b.outcome, RESOLVED.reviewersRequested);
  assert.equal(collapsedLine(b), "Reviewers requested");
});

test("a card whose PR moved on another way still says so", () => {
  for (const requested of [undefined, [], ["example/app#58"]]) {
    const b = briefStep(card(), autoBrief({ type: "facts_live", live: [], ...(requested ? { requested } : {}) })!, NOW).brief!;
    assert.equal(collapsedLine(b), RESOLVED.factEnded);
  }
});

test("reviewersAskedOn: the PRs with a review request sent or in flight, never a failed one or a merge", () => {
  const ws = workspace({ prs: [pr({ key: KEY, number: 57, snapshot: snapshot({ state: "OPEN" }) })], prActions: [
    { id: "a1", kind: "request_reviewers", reviewers: ["dana"], prs: [KEY], heads: {}, createdAt: NOW, state: "submitted", result: "ok" },
    { id: "a2", kind: "request_reviewers", reviewers: ["dana"], prs: ["example/app#58"], heads: {}, createdAt: NOW, state: "sending", result: "…" },
    { id: "a3", kind: "request_reviewers", reviewers: ["dana"], prs: ["example/app#59"], heads: {}, createdAt: NOW, state: "failed", result: "no" },
    { id: "a4", kind: "merge", prs: ["example/app#60"], heads: {}, createdAt: NOW, state: "submitted", result: "ok" },
  ] as never });
  assert.deepEqual([...reviewersAskedOn([ws])].sort(), [KEY, "example/app#58"]);
});
