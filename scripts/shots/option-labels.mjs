// --only option-labels: option labels render one way on every surface (invariant 1029, option-labels-render-one-way).
import { openCatchUp, openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["option-labels"],
  review: true,
  init: k => { kit = k; },
  // The steps-md workspace: its question's options are "`30_000` ms" and "`60_000` ms".
  states: () => kit.STEPS_MD_STATES,
  run: ({ shoot }) => optionLabelShots({ shoot }),
};

/** Option text on screen that still shows a Markdown mark (a backtick or `**`), from Follow-up's own views. */
async function rawOptionMarks(page) {
  return page.locator('[data-testid^="follow-up-view-"], [data-testid="follow-up-home-split"], [data-catch-up-card]')
    .evaluateAll(views => views.flatMap(v => (v.innerText || "").split("\n")).filter(l => /_000/.test(l) && /`|\*\*/.test(l)));
}

/**
 * One question with Markdown option labels on every surface that draws them: Home's row chips, its question in Home's
 * pane (Needs you), the side panel, a phone, and Catch up. Light and dark. A raw mark on an option fails the shot
 * (OPTION_LABELS_BEFORE=1 records it instead, for a before render of main).
 */
async function optionLabelShots({ shoot }) {
  const { DESKTOP, PHONE, STEPS_MD_STATES, openChat, openHome } = kit;
  const spec = STEPS_MD_STATES[0];
  const before = process.env.OPTION_LABELS_BEFORE === "1";
  const option = page => page.getByText(/30_000/).filter({ visible: true }).first();
  const settle = async (page, name) => {
    // A row can redraw under the locator (a fresh list read): find it again until it holds still.
    for (let i = 0; ; i++) {
      try { await option(page).waitFor({ timeout: 60_000 }); await option(page).scrollIntoViewIfNeeded({ timeout: 5_000 }); break; }
      catch (e) { if (i >= 5) throw e; await page.waitForTimeout(500); }
    }
    await page.waitForTimeout(800);
    const raw = await rawOptionMarks(page);
    if (raw.length && !before) throw new Error(`${name}: an option label shows raw Markdown: ${raw.slice(0, 3).join(" | ")}`);
  };
  for (const theme of ["light", "dark"]) {
    // Home's row: the answer chips under the row's text.
    await shoot(`option-labels-home-${theme}`, { ...DESKTOP, height: 1000 }, theme, async page => { await openHome(page); await settle(page, "option-labels-home"); });
    // The question in Home's pane (Needs you): its option rows, with the row's chips still on the left.
    await shoot(`option-labels-ask-${theme}`, { ...DESKTOP, height: 1000 }, theme, async page => {
      await openHome(page); await openHomeRow(page, spec.title);
      const title = page.locator('[data-testid^="follow-up-view-"]').getByText(/Default for maxBackoffMs/).filter({ visible: true }).first();
      await title.waitFor({ timeout: 60_000 });
      await settle(page, "option-labels-ask");
    });
    await shoot(`option-labels-panel-${theme}`, { ...DESKTOP, height: 1000 }, theme, async page => {
      await openChat(page, spec.title, spec.prompt);
      await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
      await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
      await settle(page, "option-labels-panel");
    });
    await shoot(`option-labels-phone-${theme}`, PHONE, theme, async page => { await openHome(page); await page.setViewportSize(PHONE); await settle(page, "option-labels-phone"); });
    await shoot(`option-labels-catch-up-${theme}`, { ...DESKTOP, height: 1000 }, theme, async page => {
      await openHome(page); await openCatchUp(page);
      // The deck starts on its first card; the queue rail jumps to this workspace's question.
      await page.getByText(/^Default for/).filter({ visible: true }).first().click({ timeout: 60_000 });
      await settle(page, "option-labels-catch-up");
    });
  }
}
