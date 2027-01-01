// --only settings-help-once: every settings category with every fold open, tall enough to show it whole, and its
// words saved beside the shot (settings-help-once-<category>.txt), so a run on the base and one on the PR prove the
// screens read the same after their help texts moved to shared/text/settings.ts (invariant 1130). Each shot opens a
// fresh browser context, so its folds start from their defaults (the device document is that context's storage): a
// wide copy opens them again, with no state to restore.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["settings-help-once"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, out }) => settingsHelpShots({ shoot, out }),
};

const ROOT = '[data-testid="follow-up-settings-body"]';

async function settingsHelpShots({ shoot, out }) {
  const { SETTINGS_TITLES, openSettingsAt } = kit;
  const sizes = [["desktop", { width: 1440, height: 5200 }, "light"], ["phone", { width: 390, height: 9000 }, "dark"]];
  for (const [size, vp, theme] of sizes) for (const category of Object.keys(SETTINGS_TITLES)) {
    await shoot(`shp-${category}-${size}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(vp);
      await openSettingsAt(page, category, vp);
      const root = page.locator(ROOT).filter({ visible: true }).first();
      await root.waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      // Open every fold, outermost first: a fold's own folds draw only once it is open.
      for (let round = 0; round < 6; round++) {
        const closed = root.locator('[aria-expanded="false"]').filter({ visible: true });
        const n = await closed.count();
        if (!n) break;
        for (let i = n - 1; i >= 0; i--) await closed.nth(i).click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(600);
      }
      await page.waitForTimeout(800);
      const words = await root.evaluate(el => el.innerText);
      const wide = page.viewportSize()?.width !== vp.width ? `-w${page.viewportSize()?.width}` : "";
      await fs.writeFile(join(out, `settings-help-once-${category}-${size}${wide}.txt`), words);
      // The page's own size: a wide copy (invariant 301) widens the drive's 1440.
      const drawn = page.viewportSize() ?? vp;
      const box = await root.boundingBox();
      return box ? { x: Math.max(0, Math.floor(box.x) - 8), y: Math.max(0, Math.floor(box.y) - 8), width: Math.min(drawn.width - Math.max(0, Math.floor(box.x) - 8), Math.ceil(box.width) + 16), height: Math.min(drawn.height - Math.max(0, Math.floor(box.y) - 8), Math.ceil(box.height) + 16) } : undefined;
    });
  }
}
