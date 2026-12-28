// Home's way into a review session, beside Catch up (a-review-session-goes-one-by-one, invariant 1465). Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { pr } from "./support/inbox-pr";
import { buildInbox, sessionRows, type InboxPr } from "../shared/pr-inbox";

const { BADGE_KEY, WaysIn } = await import("../client/prs-entry");
const asks = { requested: "you" as const, reviewers: [{ login: "kai-dev", state: "waiting" as const }], author: { login: "rin-q", name: "Rin Quill" } };
const waiting = (number: number, repo = "example/app") => pr({ number, repo, ...asks });

async function draw(prs: InboxPr[], o: { review?: (() => void) | null; catchUp?: boolean } = {}) {
  const client = testQueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(BADGE_KEY, { at: Date.now(), prs, logins: ["kai-dev"], seen: {} });
  let r!: Rendered;
  await act(async () => { r = create(createElement(QueryClientProvider, { client } as never, createElement(WaysIn, { theme, compact: true, review: o.review === undefined ? () => {} : o.review, children: o.catchUp ? createElement("View", {}) : null } as never))); });
  const labels = r.root.findAll(n => n.type === "Pressable").map(n => n.props.accessibilityLabel);
  const out = { labels, empty: r.toJSON() === null, press: () => (r.root.findAll(n => n.type === "Pressable")[0]!.props.onPress as () => void)() };
  return { ...out, close: async () => { await act(() => r.unmount()); client.clear(); } };
}

test("Home's Review counts what the session goes through: GitHub's, not GitLab's", async () => {
  const prs = [waiting(41), waiting(42), waiting(7, "gitlab.com/example/web")];
  const inbox = buildInbox({ now: Date.now(), logins: ["kai-dev"], prs });
  assert.equal(sessionRows(inbox).length, 2);
  let pressed = 0; const d = await draw(prs, { review: () => pressed++ });
  assert.deepEqual(d.labels, ["Review 2 pull requests"]); d.press(); assert.equal(pressed, 1); await d.close();
  const one = await draw([waiting(41)]); assert.deepEqual(one.labels, ["Review 1 pull request"]); await one.close();
});
test("nothing to review: no button, and no empty row beside no Catch up", async () => {
  const none = await draw([]); assert.ok(none.empty); await none.close();
  const off = await draw([waiting(41)], { review: null }); assert.ok(off.empty, "the Pull requests page is off"); await off.close();
  const beside = await draw([], { catchUp: true }); assert.ok(!beside.empty, "Catch up stays"); assert.deepEqual(beside.labels, []); await beside.close();
});
test("a press starts the session once: coming back to the page doesn't start it again", () => {
  const prs = readFileSync(new URL("../client/prs.tsx", import.meta.url), "utf8");
  assert.match(prs, /^let startedFor/m, "remembered outside the page, which is drawn anew each visit");
  assert.match(prs, /params\.start !== "review" \|\| !v \|\| startedFor === params\.n\) return;\s*startedFor = params\.n;/);
});
