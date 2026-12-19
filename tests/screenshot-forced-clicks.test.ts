// A forced click is confirmed (invariant 1056, a-forced-click-is-confirmed). `click({ force: true })` skips Playwright's
// own checks (visible, stable, receives the click), so a click on a control still settling lands on nothing and says
// nothing. 2026-12-18: agent-card's crew-panel shots clicked the helper agent's tab by text with force while Paseo's tab
// strip was still laying it out (one match at the sidebar's edge, the tab 200 px further right 800 ms later); the main
// agent's tab stayed selected, and the shot timed out 60 s later on a Chat fold that only shows beside the helper.
// Flaky alone, failing every time after the other crew shots. The text matched an inert copy of the tab's title
// (pointer-events: none) that Paseo draws while the strip lays out; the scene now clicks the tab's own button, only when
// it isn't selected, and waits for the helper's chat. A forced click must be followed by a wait on what it should change
// (a waitFor, or a click on what it opened), never only a sleep.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const files = ["scripts/screenshots.mjs", ...readdirSync("scripts/shots").filter(f => f.endsWith(".mjs")).map(f => `scripts/shots/${f}`)];
const FORCED = /\.click\(\{[^}]*\bforce:\s*true\b[^}]*\}\)/g;
const CONFIRMS = /\.waitFor\(|waitForFunction\(|\.click\(|expect\(|until\(/;

/** Each forced click and whether one of the next two statements that aren't a sleep confirms it. */
function forcedClicks(): { at: string; confirmed: boolean }[] {
  const out: { at: string; confirmed: boolean }[] = [];
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(FORCED)) {
      const after = src.slice(m.index! + m[0].length, m.index! + m[0].length + 1200).split(";").slice(1)
        .filter(s => s.trim() && !/^\s*await page\.waitForTimeout\(\d[\d_]*\)\s*\}?\s*$/.test(s)).slice(0, 2);
      out.push({ at: `${file}:${src.slice(0, m.index).split("\n").length}`, confirmed: after.some(s => CONFIRMS.test(s)) });
    }
  }
  return out;
}

test("screenshot scenes: every forced click is followed by a wait on what it changes", () => {
  const clicks = forcedClicks();
  assert.deepEqual(clicks.filter(c => !c.confirmed).map(c => c.at), [], "a forced click followed only by a sleep fails silently, then times out elsewhere");
});

test("the check tells a confirmed forced click from a sleep", () => {
  const sample = (src: string) => { const m = [...src.matchAll(FORCED)][0]!; return src.slice(m.index! + m[0].length).split(";").slice(1).filter(s => s.trim() && !/^\s*await page\.waitForTimeout\(\d[\d_]*\)\s*\}?\s*$/.test(s)).slice(0, 2).some(s => CONFIRMS.test(s)); };
  assert.equal(sample(`await t.click({ force: true }); await page.waitForTimeout(800); }\n await page.keyboard.press("x"); await page.keyboard.type("y");`), false);
  assert.equal(sample(`await t.click({ force: true }); await page.waitForTimeout(500);\n const f = vis(x); await f.click();`), true);
});
