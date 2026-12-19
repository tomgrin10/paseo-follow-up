import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BRIEF_KINDS, pickBrief } from "../shared/brief";
import { cardChecksPr, onlyFailingPr } from "../shared/rerun-checks";
import { INVARIANTS } from "../shared/status-invariants";

/**
 * a-checks-action-names-its-own-pr (2026-12-17, the developer): an action card asking them to renew a login, a task
 * with no PR of its own, showed "Rerun failed checks" because its workspace had one PR with failing checks. Every repo,
 * PR and check name here is invented.
 */
const failing = { key: "pr:acme/app#41", snapshot: { state: "OPEN", failedChecks: ["lint"] } };
const green = { key: "pr:acme/app#42", snapshot: { state: "OPEN", failedChecks: [] as string[] } };

test("the reported case: an agent's action card about a login gets no checks action from the workspace's failing PR", () => {
  const card = pickBrief({ agent: { ask: "Renew the acme-cloud login: run acme login in a terminal", kind: "action" } });
  assert.equal(card.kind, "action");
  assert.equal(onlyFailingPr([failing, green]), failing, "the workspace does have exactly one failing PR");
  assert.equal(cardChecksPr(card, [failing, green]), null);
});

test("a card that names a PR speaks for that PR only", () => {
  assert.equal(cardChecksPr({ kind: "action", links: [{ pr: failing.key }] }, [failing, green]), failing);
  assert.equal(cardChecksPr({ kind: "review", factsPr: green.key }, [failing, green]), green, "its own PR, even when another PR fails");
  assert.equal(cardChecksPr({ kind: "review", moves: [{ prKey: "pr:acme/app#99" }] }, [failing]), null, "a PR the workspace doesn't track: none");
});

test("only a card with no ask of its own (\"1 repair ready\") speaks for the workspace's only failing PR", () => {
  for (const kind of BRIEF_KINDS) assert.equal(cardChecksPr({ kind }, [failing]), kind === "unknown" ? failing : null, kind);
  assert.equal(cardChecksPr({ kind: "unknown" }, [failing, { ...green, snapshot: { state: "OPEN", failedChecks: ["test"] } }]), null, "two failing PRs: no guess");
});

test("the status invariant holds over the grid, and the card reads its PR through cardChecksPr", () => {
  const inv = INVARIANTS.find(i => i.id === "a-checks-action-names-its-own-pr");
  assert.ok(inv);
  assert.equal(inv!.check({ prs: [failing, green] } as never, Date.now()), null);
  const card = readFileSync(new URL("../client/brief.tsx", import.meta.url), "utf8");
  assert.match(card, /cardChecksPr\(b, workspace\?\.prs\)/);
  assert.doesNotMatch(card, /onlyFailingPr/, "the card never guesses a PR itself");
});
