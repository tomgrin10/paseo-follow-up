// What a kept scene waits for is what its fixture produces (invariant scene-fixtures-match-the-app). 2026-12-16: three
// kept scenes had rotted unseen, because nothing ran them. prs-gitlab and restart passed on their own and failed only
// beside brief-design, whose seed-narrowing trait dropped their workspaces; brief-design waited for its stored headline
// exactly, though the page has drawn it with "· N need you" since #884. These checks run without a daemon or a browser.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NARROWS_SEED, RIDES_ON_SEED, loadScenes, seedConflict } from "../scripts/shots/index.mjs";
import { drawnHeadline } from "../scripts/shots/brief-design.mjs";
import { askStepName } from "../scripts/view-ask.mjs";
import { withNeeds } from "../shared/daily-message.ts";

test("scene fixtures: every trait that empties the shared seed is in NARROWS_SEED", () => {
  const text = readFileSync("scripts/screenshots.mjs", "utf8");
  const narrowing = [...text.matchAll(/if \(wants\("([a-z0-9-]+)"\)\) specs\.splice\(0, specs\.length\b/g)].map(m => m[1]);
  assert.ok(narrowing.length >= 1, "found the seed's narrowing traits");
  assert.deepEqual([...new Set(narrowing)].sort(), [...NARROWS_SEED].sort(), "a trait that empties the seed must be in NARROWS_SEED (scripts/shots/index.mjs)");
  assert.match(text, /seedConflict\(only, /, "scripts/screenshots.mjs refuses a run that shares a narrowed seed");
});

test("scene fixtures: a seed-narrowing scene runs on its own", () => {
  const traits: Record<string, string[]> = { "brief-design": ["overseer-provider", "seed-audit-billing-email"], "prs-gitlab": ["prs-api"], restart: [] };
  const of = (n: string) => traits[n] ?? [];
  assert.equal(seedConflict(["brief-design"], of), null);
  assert.equal(seedConflict(["prs-gitlab", "restart"], of), null);
  assert.match(seedConflict(["activity", "brief-design", "prs-gitlab", "restart"], of) ?? "", /^brief-design narrows the shared seed .* not with activity, prs-gitlab, restart$/);
  // dictation-boxes rides on the set it names and uses that set's seed as it is (docs/testing.md).
  assert.deepEqual(RIDES_ON_SEED, ["dictation-boxes"]);
  const withPanel = (n: string) => n === "overseer-panel" ? ["seed-audit-billing-email"] : of(n);
  assert.equal(seedConflict(["dictation-boxes", "overseer-panel"], withPanel), null);
  assert.match(seedConflict(["dictation-boxes", "brief-design", "prs-gitlab"], of) ?? "", /^brief-design narrows the shared seed .* not with prs-gitlab$/);
});

test("scene fixtures: every scene file's names are accepted by --only", async () => {
  // The beta cut renders every scene by name (docs/releasing.md); a scene the name check refuses never renders.
  // 2026-12-17: overseer-pane had no review flag, so --only overseer-pane failed as an unknown shot.
  const text = readFileSync("scripts/screenshots.mjs", "utf8");
  const known = text.match(/^const REVIEW_SHOTS = \[.*\];$/m)?.[0] ?? "";
  assert.match(known, /\.\.\.SCENES\.flatMap\(s => s\.names\)\]/, "REVIEW_SHOTS takes every scene file's names, not only review ones");
  assert.ok((await loadScenes()).some(s => s.names.includes("overseer-pane")));
});

test("scene fixtures: brief-design waits for today's headline as the page draws it", () => {
  const stored = "2 asks from Slack, ACME-431 raised to Urgent";
  for (const needs of [0, 1, 2, 12]) assert.match(withNeeds(stored, needs), drawnHeadline(stored), `with ${needs} waiting`);
  // Still exact: another headline, or the Assistant row's dated line, is not today's headline.
  assert.doesNotMatch("Nothing new since yesterday", drawnHeadline(stored));
  assert.doesNotMatch(`Wed, Mar 4 · ${stored}`, drawnHeadline(stored));
  assert.match(withNeeds("A (b) [c] + d?", 3), drawnHeadline("A (b) [c] + d?"), "regex characters in a headline");
});

test("scene fixtures: a scene that connects a source turns Sources on through kit.sourcesOn", async () => {
  // A fresh install's worker start turns Sources off once without waiting (server/source-setup.ts freshDefault). A scene
  // that turned it on itself raced that write, and one that never did hit "Sources is turned off" (2026-12-17 scan,
  // class 7: compass, compass-readers, compass-suggest, morning-brief). kit.sourcesOn waits for the default first.
  const main = readFileSync("scripts/screenshots.mjs", "utf8");
  assert.match(main, /async function sourcesOn\(call, home\) \{\n\s+await until\("the fresh install's Sources default"/, "sourcesOn waits for the fresh default");
  for (const s of await loadScenes()) {
    const text = readFileSync(`scripts/shots/${s.file}`, "utf8");
    if (/sources-fixture\.json"\), JSON\.stringify\(\{ compass: true/.test(text)) assert.match(text, /kit\.sourcesOn\(call, home\)/, `${s.file} connects a source and must turn Sources on with kit.sourcesOn`);
    assert.doesNotMatch(text, /freshOffAt/, `${s.file}: wait for the fresh default through kit.sourcesOn, not its own copy`);
    // Summaries left on its default runs on the harness's fixture, where Compass never reads: put it back on the fake claude.
    assert.doesNotMatch(text, /role: "about", entry: null/, `${s.file} resets Summaries to the fixture; use kit.SUMMARIES_ON_CLAUDE`);
  }
  assert.match(main, /if \(summariesOnClaude\) await call\("follow\.set-agent-setting", \{ role: "about", entry: SUMMARIES_ON_CLAUDE \}\)/, "a run with a model-answering fake claude pins Summaries to it");
});

test("scene fixtures: no scene waits for Home's removed brief pane", async () => {
  // 2.8.0 (f4ada8132) folded Home's brief pane into the Assistant panel: no "Morning brief" row, no Since block
  // ("… · your Linear queue"), no "Needs you today". Five scenes still waited for them (2026-12-17 scan, class 6).
  for (const file of ["scripts/screenshots.mjs", ...(await loadScenes()).map(s => `scripts/shots/${s.file}`)]) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /getByText\("Morning brief", \{ exact: true \}\)/, `${file} clicks the removed Morning brief row`);
    assert.doesNotMatch(text, /your Linear queue\$\//, `${file} waits for the removed Since block`);
    assert.doesNotMatch(text, /Needs you today · /, `${file} waits for the removed brief's Needs you today`);
  }
});

test("scene fixtures: openAsk's step matcher reads the Overview card's step label", async () => {
  // The side panel and a phone draw the Overview's Needs-you card, not ask rows (invariant 343); its steps speak as
  // "Ask 2 of 6: <title>, Q2" (client/view-r.tsx). scripts/view-ask.mjs finds a step by that label (2026-12-17, class 5).
  const view = readFileSync("client/view-r.tsx", "utf8");
  assert.match(view, /accessibilityLabel=\{`Ask \$\{j \+ 1\} of \$\{asks\.length\}: \$\{r\.number \? questionSpoken\(\{ id: r\.number, title: r\.title \}\) : r\.title\}`\}/, "the card's step label");
  assert.match(view, /testID="follow-up-board-needs"/, "the card's test id");
  const { questionSpoken } = await import("../shared/question-title.ts");
  const label = `Ask 2 of 6: ${questionSpoken({ id: "Q2", title: "Retry every failure?" })}`;
  for (const re of [/, Q2(,|$)/, /Retry every failure\?/, /^Retry every/]) assert.match(label, askStepName(re));
  assert.doesNotMatch(label, askStepName(/, Q1(,|$)/));
});
