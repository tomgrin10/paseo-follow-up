// An in-flight PR action names its PR on the Pull requests card. #312's critique: five review requests in flight drew
// five identical "Waiting for GitHub to confirm the review request." rows, none saying which PR. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { inFlightLine } from "../shared/pr-status";

const prs = [
  { key: "p1", repo: "example/app", number: 41, snapshot: { title: "Retry the export once" } },
  { key: "p2", repo: "example/app", number: 42, snapshot: { title: "Log the retry" } },
  { key: "p3", repo: "example/tools", number: 7, snapshot: { title: "Bump the linter" } },
];

test("a one-PR action names its PR and keeps the status", () => {
  assert.equal(inFlightLine({ prs: ["p1"], result: "Waiting for GitHub to confirm the review request." }, prs, "example/app"),
    "#41 Retry the export once · Waiting for GitHub to confirm the review request.");
});

test("a stack action names every PR, another repository qualified", () => {
  assert.equal(inFlightLine({ prs: ["p2", "p3"], result: "Waiting for GitHub to confirm the merge queue label." }, prs, "example/app"),
    "#42, example/tools#7 · Waiting for GitHub to confirm the merge queue label.");
});

test("five requests in flight read as five different rows", () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ key: `k${i}`, repo: "example/app", number: 100 + i, snapshot: { title: `Change ${i}` } }));
  const lines = many.map(p => inFlightLine({ prs: [p.key], result: "Waiting for GitHub to confirm the review request." }, many, "example/app"));
  assert.equal(new Set(lines).size, 5);
});

test("a PR the workspace no longer lists still leaves the status", () => {
  assert.equal(inFlightLine({ prs: ["gone"], result: "Submitting to Graphite…" }, prs, "example/app"), "Submitting to Graphite…");
});

test("a PR not read yet names its reference alone", () => {
  assert.equal(inFlightLine({ prs: ["p9"], result: "Sending to GitHub…" }, [{ key: "p9", repo: "example/app", number: 9, snapshot: null }], "example/app"), "#9 · Sending to GitHub…");
});
