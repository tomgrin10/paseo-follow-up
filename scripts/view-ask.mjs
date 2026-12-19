// The new workspace view's asks, wherever a place draws them (invariant 343, the-overview-shows-the-whole-workspace).
//
// A wide tab lists the asks as index rows beside the reader. The side panel and a phone draw no index rows for them:
// the Overview's board sits in the index's place, and its Needs-you card shows one ask at a time behind numbered steps
// ("Ask 2 of 6: <title>", 71b176da3 and 76f947db3, 2026-12-08). Scenes written for the rows timed out on the panel and
// the phone (2026-12-17 scan, class 5). openAsk opens an ask either way and returns what holds it, so a scene names the
// ask, never the place's layout.

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const first = l => l.filter({ visible: true }).first();

/** Where index rows are drawn: the wide view's index beside its reader, or the side panel's column beside a tab. */
const ROWS = '[data-testid="follow-up-index-split"], [data-testid="follow-up-panel-column"]';
/** The Overview board's Needs-you card (client/view-r.tsx NeedsCard). */
export const askCard = page => first(page.getByTestId("follow-up-board-needs"));
/** The wide view's reader (beside the index rows). */
export const askReader = page => first(page.getByTestId("follow-up-reader"));

/**
 * Which way this view shows its asks: "board" (side panel, phone: the Overview's card) or "rows" (a wide tab: index
 * rows beside the reader). Waits for one of them.
 */
export async function askPlace(page, { timeout = 30_000 } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    // Rows first: a wide tab's reader draws the Overview's card too, beside its index rows.
    if (await first(page.locator(ROWS)).isVisible().catch(() => false)) return "rows";
    if (await askCard(page).isVisible().catch(() => false)) return "board";
    await page.waitForTimeout(250);
  }
  throw new Error("the workspace view shows neither the Overview's Needs-you card nor the index beside the reader");
}

/** The name of the Overview card's step for an ask whose title matches `re`: "Ask 2 of 6: <title>, Q2" (client/view-r.tsx). */
export const askStepName = re => new RegExp(`^Ask \\d+ of \\d+: .*${re.source.replace(/^\^/, "")}`, re.flags);
/** The Overview card's step for the ask whose title matches `re`. */
export const askStep = (page, re) => first(askCard(page).getByRole("button", { name: askStepName(re) }));

/**
 * Opens the ask whose title matches `title` (a string, or a RegExp over its title) and returns the locator holding it:
 * the board's card (its step pressed; a lone ask has no steps and is shown already), or the reader (its index row
 * pressed by its title, never its middle: a row's one-click chips answer it).
 */
export async function openAsk(page, title, { timeout = 30_000 } = {}) {
  const re = title instanceof RegExp ? title : new RegExp(esc(title));
  if (await askPlace(page, { timeout }) === "board") {
    const card = askCard(page);
    const step = askStep(page, re);
    // A step's name carries the title and its id ("<title>, Q2"), which the card draws apart: with steps, wait for the
    // step to be selected; a lone ask (no steps) is matched by its title.
    if (await step.count()) {
      await step.click();
      const end = Date.now() + timeout;
      while (await step.getAttribute("aria-selected") !== "true") { if (Date.now() > end) throw new Error(`the Overview card's step for ${re} never became selected`); await page.waitForTimeout(100); }
    }
    else await first(card.getByText(re)).waitFor({ timeout });
    return card;
  }
  const index = first(page.locator('[data-testid="follow-up-index"], [data-testid="follow-up-panel-column"]'));
  await first(index.getByRole("button", { name: re })).click({ position: { x: 60, y: 12 }, timeout });
  const reader = askReader(page);
  await first(reader.getByText(re)).waitFor({ timeout });
  return reader;
}
