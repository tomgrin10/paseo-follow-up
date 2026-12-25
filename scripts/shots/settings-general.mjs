// --only settings-general: Settings → General (docs/settings.md), whole in one frame: as it comes, then on Beta with every
// fold open. 1440 and the phone, light and dark. Checks: no sideways scroll. Writes settings-general.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["settings-general"],
  review: true,
  init: k => { kit = k; },
  run: ctx => generalShots(ctx),
};

async function generalShots({ shoot, call, out }) {
  const { DESKTOP, PHONE, openSettingsAt, openSettingsFold } = kit;
  const results = [];
  const vis = l => l.filter({ visible: true }).first();
  const state = async (name, says, drive) => {
    for (const [device, vp] of [["1440", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
      const shot = `settings-general-${name}-${device}-${theme}`;
      await shoot(shot, vp, theme, async page => {
        await openSettingsAt(page, "general", vp);
        for (const words of ["Updates", "Help"]) await vis(page.getByText(words, { exact: true })).waitFor({ timeout: 60_000 });
        await drive?.(page);
        for (const words of says) await vis(page.getByText(words)).waitFor({ timeout: 30_000 });
        await page.waitForTimeout(800);
        // As tall as the page's own scroller, so nothing is below the frame.
        const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].filter(el => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)).map(el => el.scrollHeight - el.clientHeight), 0));
        await page.setViewportSize({ width: vp.width, height: Math.min(vp.height + tall + 40, 7000) });
        await page.waitForTimeout(600);
        results.push({ shot, tall, ok: !await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1) });
      }, { noWide: true });
    }
  };
  await state("default", ["When a new version is out", "What Follow-up reads and changes"]);
  await call("follow.set-updates", { channel: "beta" }).catch(() => null);
  await state("open", ["Versions", "Release notes and past updates", "Send Follow-up reports to"], async page => {
    await openSettingsFold(page, / versions · /);
    await openSettingsFold(page, /^Keep my reports on this computer/);
  });
  await fs.writeFile(join(out, "settings-general.json"), JSON.stringify(results, null, 2));
  if (results.some(r => !r.ok)) kit.fail?.(`settings-general: ${JSON.stringify(results.filter(r => !r.ok))}`);
}
