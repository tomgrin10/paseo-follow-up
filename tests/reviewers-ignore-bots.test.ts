// reviewers-are-people (invariant 1067): a bot's review or request, and the author's own review, never count as a PR
// having reviewers. One rule (shared/reviewers.ts countsAsReviewer) on every surface that asks: Add reviewers' refusal,
// the "No reviewers yet" section and its one-click preset, the Home card's line, and list_prs needs_reviewers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInbox, refuseWhy, sectionOf } from "../shared/pr-inbox";
import { prKeyOf } from "../shared/forge";
import { countsAsReviewer, noReviewers } from "../shared/reviewers";
import { parsePr } from "../server/github";
import { parsePrNode } from "../server/pr-inbox";
import { NOW, pr } from "./support/inbox-pr";
import { pr as trackedPr } from "./fixtures";

// Invented: acme/app, author alice; reviews from a typed bot, an untyped "[bot]" login and alice herself.
const botsAndSelf = [
  { login: "review-bot", bot: true, state: "commented" as const },
  { login: "lint-helper[bot]", state: "commented" as const },
  { login: "alice", state: "commented" as const },
];
const page = (reviewers: typeof botsAndSelf) => pr({ number: 7, repo: "acme/app", author: { login: "alice", name: "Alice" }, reviewers });

test("the rule: a requested team or a person who isn't the author; never a bot, by type or by [bot] login", () => {
  assert.equal(countsAsReviewer({ login: "bob" }, "alice"), true);
  assert.equal(countsAsReviewer({ login: "@acme/core", team: true }, "alice"), true);
  assert.equal(countsAsReviewer({ login: "review-bot", bot: true }, "alice"), false);
  assert.equal(countsAsReviewer({ login: "lint-helper[bot]" }, "alice"), false);
  assert.equal(countsAsReviewer({ login: "Alice" }, "alice"), false, "the author, whatever the case");
});

test("Pull requests page: bot and self reviews leave the PR in No reviewers yet, and Add reviewers isn't refused", () => {
  const p = page(botsAndSelf);
  assert.equal(sectionOf(p, ["alice"], NOW), "noreviewers");
  const inbox = buildInbox({ prs: [p], logins: ["alice"], now: NOW });
  const row = inbox.rows.get(prKeyOf("acme/app", 7))!;
  assert.equal(refuseWhy("add_reviewers", row), null, "add_reviewers with nobody named is not refused with 'has reviewers'");
  // A person on it still counts.
  const asked = buildInbox({ prs: [page([...botsAndSelf, { login: "bob", state: "commented" }])], logins: ["alice"], now: NOW });
  assert.equal(refuseWhy("add_reviewers", asked.rows.get(prKeyOf("acme/app", 7))!), "has reviewers");
});

test("GitHub's page read marks an untyped [bot] login as a bot", () => {
  const node: any = { repository: { nameWithOwner: "acme/app" }, number: 7, title: "Change", url: "https://github.com/acme/app/pull/7", state: "OPEN", isDraft: false,
    author: { login: "alice" }, reviewRequests: { nodes: [{ requestedReviewer: { login: "helper[bot]" } }] },
    latestReviews: { nodes: [{ state: "COMMENTED", author: { login: "lint-helper[bot]" } }, { state: "COMMENTED", author: { __typename: "Bot", login: "review-bot" } }] } };
  const p = parsePrNode(node, ["alice"], new Set());
  assert.ok(p, "the fixture parses");
  assert.ok(p!.reviewers.every(r => r.bot), JSON.stringify(p!.reviewers));
});

test("list_prs needs_reviewers: a requested bot leaves the PR needing reviewers (the read stays complete)", () => {
  const data: any = { title: "Change", url: "fixture", state: "OPEN", headRefOid: "head", baseRefName: "main", isDraft: false, mergeable: "MERGEABLE", author: { login: "alice" },
    reviewRequests: { nodes: [{ requestedReviewer: { __typename: "Bot", login: "review-bot" } }], pageInfo: { hasNextPage: false } },
    latestReviews: { pageInfo: { hasNextPage: false }, nodes: [{ state: "COMMENTED", author: { __typename: "Bot", login: "review-bot" } }, { state: "COMMENTED", author: { __typename: "User", login: "alice" } }] },
    reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } }, commits: { nodes: [] } };
  assert.equal(noReviewers(trackedPr({ snapshot: parsePr(data, "main", "now", []) })), true);
});
