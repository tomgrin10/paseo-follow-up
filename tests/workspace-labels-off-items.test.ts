import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_HOME_VIEW, itemRow, rowDetail } from "../shared/home-arrange";
import { HOME_GROUPS, type PaseoWorkspaceLite, type Workstream } from "../shared/home";
import { INVARIANTS } from "../shared/status-invariants";
import { workspaceLabelTip } from "../shared/workspace-labels";

/**
 * an-item-row-never-shows-workspace-labels (2026-12-17, the developer on a Needs-you Question row that ended in
 * "● Deferred": "why does it say deferred here if you don't have deferred messages?"). A Paseo workspace label
 * describes the workspace (another plugin set it because some agent there has messages scheduled), but Home drew it
 * on the row's detail line beside the question and its PR, where it read as the question's state.
 */
const root = join(import.meta.dirname, "..");
const read = (f: string) => readFile(join(root, f), "utf8");
const row = (group: string) => ({ key: "ws:w1", agentId: null, workspaceId: "w1", title: "Tidy the parser", agent: null, project: "orchard/kiln", group, tier: null, icon: "Circle", tone: "muted",
  line: "Question · Which cache?", word: "Question", badges: [], pr: { label: "#77", tone: "muted" }, at: null, readyToArchive: false, sig: `w1:${group}` }) as unknown as Workstream;
const facts = (id: string) => id === "w1" ? { id, name: id, project: null, activityAt: null, branch: "lark/parser", labels: ["Snoozed", "slate"] } as unknown as PaseoWorkspaceLite : undefined;
const view = { ...DEFAULT_HOME_VIEW, show: { ...DEFAULT_HOME_VIEW.show, labels: true } };

test("an item row (Needs you, Updates) draws no workspace label, in every layout", () => {
  for (const group of ["needs", "updates"]) for (const narrow of [false, true]) {
    const d = rowDetail(row(group), view, facts, narrow);
    assert.deepEqual(d.labels, [], `${group} ${narrow ? "narrow" : "wide"}: the item row shows the workspace's labels`);
  }
});

test("the workspace's own row (every other group) keeps its labels as Display › Show says", () => {
  for (const group of HOME_GROUPS.filter(g => g !== "needs" && g !== "updates")) {
    assert.equal(itemRow(row(group)), false, group);
    assert.deepEqual(rowDetail(row(group), view, facts, false).labels, ["Snoozed", "slate"], `${group}: the workspace row lost its labels`);
  }
  assert.ok(itemRow(row("needs")) && itemRow(row("updates")));
});

test("the status invariant guards it", () => {
  const inv = INVARIANTS.find(i => i.id === "an-item-row-never-shows-workspace-labels");
  assert.ok(inv, "the invariant is registered");
  assert.equal(inv!.check({} as never, Date.now()), null);
});

test("a label's hover says what it is", () => {
  assert.equal(workspaceLabelTip("Snoozed"), "Workspace label: Snoozed. It describes this workspace, not one ask or pull request.");
});

test("every drawn workspace label wears the tip (hoverTitle), and both workspace headers draw them", async () => {
  const list = await read("client/home-list.tsx");
  const meta = list.slice(list.indexOf("function MetaLine("), list.indexOf("function SectionHeader("));
  assert.match(meta, /<WorkspaceLabel\b/, "Home's detail line draws labels through the one component");
  assert.doesNotMatch(meta, /d\.labels\) parts\.push\(<View/, "no hand-drawn label without its tip");
  const one = await read("client/workspace-labels.tsx");
  assert.match(one, /hoverTitle\(/, "the label component wears hoverTitle (invariant 1009's hover rule)");
  assert.match(one, /workspaceLabelTip\(/);
  for (const f of ["client/header.tsx", "client/view-r-header.tsx"]) assert.match(await read(f), /<WorkspaceLabels\b/, `${f}: the workspace header shows its labels`);
  assert.match(await read("client/panel.tsx"), /useWorkspaceLabels\(/, "the panel reads the workspace's labels from Paseo");
});
