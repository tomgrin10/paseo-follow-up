import test from "node:test";
import assert from "node:assert/strict";
import { updateObligation } from "../server/obligations";
import { lifecycleWrite } from "../shared/follow-up";
import { clock, pr, workspace } from "./fixtures";

/**
 * an-update-is-judged-by-what-it-supplies (invariant 1018). A task whose stored title starts with a lifecycle word ("Merge gate: ...")
 * was refused on every update by id, even one that changed only its status: the lifecycle check judged the stored
 * title, which an update by id keeps (title-kept-by-id), so the task could never be re-dated or closed. The check
 * judges only a title the write supplies: a new task's, or a changed one.
 */
const MAIN = "main-agent";
const KEY = "example/app#1";
const TITLE = "Merge gate: hold a stacked PR whose base already landed";
const seeded = (afterPrs: string[] = [KEY]) => {
  const w = workspace({ prs: [pr()], obligations: [] });
  // An older build stored it (or a developer's edit did); the write path no longer gets to judge that title.
  w.obligations.push({ id: "a1b2c3d4-0000-4000-8000-00000000000a", title: TITLE, status: "waiting", afterPrs, evidence: "", enable_follow_up: false, category: "follow_up", revision: 0 });
  return { w, id: w.obligations[0]!.id };
};
const update = (w: ReturnType<typeof seeded>["w"], id: string, patch: Record<string, unknown>) =>
  updateObligation(w, { id, caller: MAIN, now: clock, status: "pending", ...patch });

test("an-update-is-judged-by-what-it-supplies: the reported call (waiting, afterPrs, deployed, plain evidence) is accepted", () => {
  const { w, id } = seeded([]);
  const o = update(w, id, { status: "waiting", afterPrs: [KEY], dependencyStage: "deployed", evidence: "Waits for the rollout to finish." });
  assert.equal(o.status, "waiting");
  assert.deepEqual(o.afterPrs, [KEY]);
  assert.equal(o.title, TITLE, "the stored title is kept");
});

test("an-update-is-judged-by-what-it-supplies: status alone", () => {
  const { w, id } = seeded();
  assert.equal(update(w, id, { status: "working" }).status, "working");
});

test("an-update-is-judged-by-what-it-supplies: evidence alone, closing the task", () => {
  const { w, id } = seeded();
  const o = update(w, id, { status: "done", evidence: "The gate held three stacks in a row." });
  assert.equal(o.status, "done");
  assert.ok(o.finishedAt);
});

test("an-update-is-judged-by-what-it-supplies: recheck alone", () => {
  const { w, id } = seeded();
  const o = update(w, id, { recheck: "2026-01-09" });
  assert.equal(o.recheckAt, "2026-01-09T00:00:00.000Z");
});

test("an-update-is-judged-by-what-it-supplies: afterPrs alone", () => {
  const { w, id } = seeded([]);
  assert.deepEqual(update(w, id, { afterPrs: [KEY] }).afterPrs, [KEY]);
});

test("an-update-is-judged-by-what-it-supplies: the stored title passed back unchanged", () => {
  const { w, id } = seeded();
  assert.equal(update(w, id, { title: TITLE, status: "waiting", afterPrs: [KEY] }).status, "waiting");
});

test("an-update-is-judged-by-what-it-supplies: a supplied lifecycle-only title is still refused, new or changed", () => {
  const { w, id } = seeded();
  const refusal = /belong in Pull requests/;
  assert.throws(() => updateObligation(w, { title: "Merge the approved PR", status: "waiting", afterPrs: [KEY], caller: MAIN, now: clock, new: true }), refusal, "a new task's title");
  assert.throws(() => update(w, id, { title: "Approve the open PR", status: "waiting", afterPrs: [KEY] }), refusal, "a changed title");
  assert.equal(w.obligations.length, 1, "nothing is added");
  assert.equal(w.obligations[0]!.title, TITLE, "nothing is changed");
});

test("an-update-is-judged-by-what-it-supplies: lifecycleWrite judges a title only when the write brings it", () => {
  assert.equal(lifecycleWrite({ title: TITLE }, { title: TITLE, afterPrs: [KEY] }), false, "kept title");
  assert.equal(lifecycleWrite({ title: "Verify the rollout" }, { title: "Merge the approved PR", afterPrs: [KEY] }), true, "changed title");
  assert.equal(lifecycleWrite(undefined, { title: "Merge the approved PR", afterPrs: [KEY] }), true, "new task");
  assert.equal(lifecycleWrite(undefined, { title: "Verify the rollout", afterPrs: [KEY] }), false, "a real follow-up");
});
