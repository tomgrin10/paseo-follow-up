// The Pull requests page on large screens (fu-406, PR B): the row's columns sit near its title at 2560, and the
// workspace PR sheet is wide enough on a large screen for its facts to stand beside the reading.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wideLayout, TITLE_MAX } from "../shared/pr-inbox";
import { prSheetWidth, SHEET_MAX, SHEET_WIDE_FROM } from "../shared/dialog-fit";

test("a roomy list caps the title and gives the width to real columns: reviewer names, and the repository on a mixed page", () => {
  assert.deepEqual(wideLayout(2010, true), { titleMax: TITLE_MAX, names: true, repo: true }, "2560: names and the repository");
  assert.deepEqual(wideLayout(2010, false), { titleMax: TITLE_MAX, names: true, repo: false }, "one repository: no column to repeat it");
  assert.deepEqual(wideLayout(1360, true), { titleMax: TITLE_MAX, names: false, repo: false }, "1920: the columns as they were");
  assert.deepEqual(wideLayout(880, true), { titleMax: TITLE_MAX, names: false, repo: false }, "1440");
  assert.ok(TITLE_MAX >= 720 && TITLE_MAX <= 960, "a title still reads on one line at its cap");
});

test("the PR sheet crosses 680 px of reading on a large screen, and keeps the host's dialog below it", () => {
  const facts = 680 + 2 * 20; // the facts go beside the reading in a box 680 px and over (docs/prs.md), inside the sheet's 20 px inset
  for (const w of [1440, 1920, 2560]) {
    const width = prSheetWidth(w);
    assert.ok(width !== null && width >= facts, `${w}: ${width}`);
    assert.ok(width! <= SHEET_MAX && width! <= w - 96, `${w}: never past its cap or the window`);
  }
  assert.equal(prSheetWidth(SHEET_WIDE_FROM - 1), null, "a smaller window keeps the host's dialog");
  assert.equal(prSheetWidth(844), null, "a landscape phone keeps the host's dialog");
});
