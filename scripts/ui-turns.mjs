// Paseo 0.17+ folds a finished turn (Settings → Chat display, "Collapse turns" by default) behind one summary row
// (`turn-summary`), Follow-up's cards in it too. A scene that shoots something inside a finished turn opens the
// turns that hide it first, exactly as the developer would, and never looks past the fold any other way.
// The row's button carries no aria-expanded on web (React Native web drops accessibilityState), so each summary is
// pressed once, in order, until the target shows; pressing one twice would fold it again.
export const TURN_SUMMARY = '[data-testid="turn-summary"] [role="button"]';

export async function openTurnsFor(page, target, { timeout = 60_000 } = {}) {
  const end = Date.now() + timeout;
  const opened = new Set();
  for (;;) {
    try { await target.waitFor({ timeout: 2_000 }); return; } catch (e) { if (Date.now() > end) throw e; }
    const rows = await page.locator(TURN_SUMMARY).filter({ visible: true }).all();
    for (const row of rows) {
      const key = await row.evaluate(el => { const all = [...document.querySelectorAll('[data-testid="turn-summary"]')]; return `${all.indexOf(el.closest('[data-testid="turn-summary"]'))}:${el.textContent}`; }).catch(() => null);
      if (!key || opened.has(key)) continue;
      opened.add(key);
      await row.click().catch(() => {});
      break;
    }
  }
}
