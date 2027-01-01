// --only settings-tabs: Follow-up's settings page and every way to it (docs/settings.md#navigation): the list of pages
// in order, a phone's list, the button on Paseo's plugin page, links, old addresses and the keyboard alone.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { settingsBack, settingsClip, settingsDoor, settingsDoorUrl, settingsPageButton, settingsPageUrl } from "../settings-page.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["settings-tabs"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, out }) => settingsTabsShots({ shoot, out }),
};

async function settingsTabsShots({ shoot, out }) {
  const { DESKTOP, PHONE, ORIGIN, SERVER_ID, SETTINGS_TITLES, failures, log, openHome, openSettingsAt } = kit;
  const checks = [];
  const check = (name, okay, detail = {}) => { checks.push({ name, ok: !!okay, ...detail }); if (!okay) failures.push(`settings-tabs: ${name}`); log(`settings-tabs check ${okay ? "ok" : "FAILED"}: ${name} ${JSON.stringify(detail)}`); };
  const IDS = Object.keys(SETTINGS_TITLES), order = Object.values(SETTINGS_TITLES);
  const LIST = '[data-testid^="follow-up-settings-"][role="button"], button[data-testid^="follow-up-settings-"]';
  const shape = page => page.evaluate(([list, ids]) => {
    const rows = [...document.querySelectorAll(list)].filter(e => e.offsetParent && ids.includes(e.dataset.testid.slice("follow-up-settings-".length)));
    return { pages: rows.map(e => e.textContent.trim()), open: rows.filter(e => e.getAttribute("aria-current") === "page").map(e => e.textContent.trim()),
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth };
  }, [LIST, IDS]);
  /** The page settings stand on, waited for; null when they don't get there. */
  const standsOn = (page, id) => page.locator(`[data-testid="follow-up-settings-${id}"][aria-current="page"]`).filter({ visible: true }).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
  const focused = page => page.evaluate(() => { const el = document.activeElement; return { id: el?.dataset?.testid ?? null, label: el?.getAttribute("aria-label") ?? el?.textContent?.trim().slice(0, 60) ?? null, tag: el?.tagName }; });
  const path = page => { const u = new URL(page.url()); return `${u.pathname}${u.search}`; };
  const SIZES = [["desktop", DESKTOP], ["phone", PHONE]], THEMES = ["light", "dark"];

  for (const theme of THEMES) for (const [size, vp] of SIZES) for (const category of IDS) {
    await shoot(`st-${category}-${size}-${theme}`, vp, theme, async page => {
      await openSettingsAt(page, category, vp);
      await page.waitForTimeout(800);
      const got = await shape(page);
      if (size === "desktop") check(`${size} ${theme} ${category}: the ${order.length} pages in order, this one open`, JSON.stringify(got.pages) === JSON.stringify(order) && got.open.join() === SETTINGS_TITLES[category], got);
      check(`${size} ${theme} ${category}: no horizontal page scroll`, !got.overflowX, got);
      return settingsClip(page, vp);
    });
  }
  // A phone's list: every page is a row; one opens and its back row comes back to the list.
  for (const theme of THEMES) await shoot(`st-list-phone-${theme}`, PHONE, theme, async page => {
    await page.setViewportSize(PHONE); await page.goto(settingsPageUrl(ORIGIN, SERVER_ID));
    const row = title => page.getByRole("button", { name: title, exact: true }).filter({ visible: true }).first();
    for (const title of order) await row(title).waitFor({ timeout: 60_000 });
    await row(SETTINGS_TITLES.display).click(); await settingsBack(page).waitFor(); await settingsBack(page).click();
    await row(SETTINGS_TITLES.general).waitFor();
    check(`phone ${theme}: Display opened from the list and came back`, true, await shape(page));
  }, { noWide: true });
  // Paseo's plugin page keeps one screen of ours: the button.
  for (const theme of THEMES) for (const [size, vp] of SIZES) await shoot(`st-door-${size}-${theme}`, vp, theme, async page => {
    await page.setViewportSize(vp); await page.goto(settingsDoorUrl(ORIGIN, SERVER_ID));
    await settingsDoor(page).waitFor({ timeout: 60_000 });
    check(`${size} ${theme}: Paseo draws no tabs of ours`, await page.locator('[data-testid^="plugin-settings-tab-"]').filter({ visible: true }).count() === 0);
    if (theme === "light") return;
    await settingsDoor(page).click();
    const there = size === "desktop" ? await standsOn(page, "general") : await page.getByRole("button", { name: SETTINGS_TITLES.general, exact: true }).filter({ visible: true }).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
    check(`${size}: the button opens the settings page`, there, { at: path(page) });
    await page.goBack(); await settingsDoor(page).waitFor({ timeout: 20_000 });
    check(`${size}: Back returns to the button`, true);
  }, { noWide: true });
  // Links into settings: the version mark on Home opens General, ⌘K reopens the last page (Pull requests here).
  await shoot("st-links-check", DESKTOP, "dark", async page => {
    await openSettingsAt(page, "reviewers", DESKTOP); await page.waitForTimeout(800);
    await openHome(page);
    await page.getByRole("button", { name: /^Follow-up version / }).filter({ visible: true }).first().click();
    check("the version mark opens General", await standsOn(page, "general"), { at: path(page) });
    await openSettingsAt(page, "reviewers", DESKTOP); await page.waitForTimeout(800);
    await openHome(page);
    await page.keyboard.press("Control+k"); await page.waitForTimeout(400);
    await page.keyboard.type("Follow-up: settings"); await page.waitForTimeout(500); await page.keyboard.press("Enter");
    check("⌘K Follow-up: settings reopens Pull requests", await standsOn(page, "reviewers"), { at: path(page) });
    // A link counts once: what was picked after it stays through a reload.
    await openSettingsAt(page, "agents", DESKTOP); await settingsPageButton(page, "display").click(); await page.waitForTimeout(600);
    check("a page picked after a link opens", await standsOn(page, "display"));
    return settingsClip(page, DESKTOP);
  }, { noWide: true });
  // The addresses each page had while Paseo drew them as tabs (until 2.12), loaded from a bookmark, the way each Paseo writes them.
  await shoot("st-old-addresses-check", DESKTOP, "light", async page => {
    for (const id of IDS.filter(id => id !== "general")) for (const address of [`/settings/hosts/${SERVER_ID}/plugins/follow-up/${id}`, ...(kit.paseoAtLeast(kit.paseoVersion, 0, 23) ? [`/plugins/hosts/${SERVER_ID}/follow-up/${id}`] : [])]) {
      await page.goto(`${ORIGIN}${address}`);
      check(`the old address ${address.replace(SERVER_ID, "<host>")} opens ${SETTINGS_TITLES[id]}`, await standsOn(page, id), { at: path(page) });
    }
    return settingsClip(page, DESKTOP);
  }, { noWide: true });
  // The keyboard alone: Tab from the search through the pages, Enter opens one, / searches, Enter on a match lands on its control.
  await shoot("st-keyboard-check", DESKTOP, "dark", async page => {
    await openSettingsAt(page, "general", DESKTOP);
    const field = page.getByLabel("Search all settings").filter({ visible: true }).first();
    await field.focus();
    const met = [];
    for (let i = 0; i < 12 && met.length < IDS.length; i++) { await page.keyboard.press("Tab"); const at = await focused(page); if (at.id?.startsWith("follow-up-settings-")) met.push(at.id.slice("follow-up-settings-".length)); }
    check("Tab goes through the pages in order", met.join() === IDS.join(), { met });
    check("the focused page has a ring", await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 || s.boxShadow !== "none"; }));
    await page.keyboard.press("Enter");
    check("Enter opens the page under the cursor", await standsOn(page, IDS.at(-1)));
    await page.keyboard.press("Tab"); const next = await focused(page);
    check("Tab goes on into the page", !!next.tag && next.tag !== "BODY" && !IDS.some(id => next.id === `follow-up-settings-${id}`), next);
    await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Shift+Tab");
    check("Shift+Tab comes back to the list", IDS.includes((await focused(page)).id?.slice("follow-up-settings-".length)), await focused(page));
    await page.keyboard.press("/"); await page.waitForTimeout(200);
    check("/ goes to the search", await field.evaluate(el => el === document.activeElement));
    await page.keyboard.type("fixes sent at once", { delay: 15 }); await page.waitForTimeout(400); await page.keyboard.press("Enter");
    check("Enter on a match opens its page", await standsOn(page, "agents"));
    const row = page.getByText("Fixes sent at once", { exact: true }).filter({ visible: true }).first(); await row.waitFor({ timeout: 20_000 }); await page.waitForTimeout(1500);
    const at = await focused(page), rowBox = await row.boundingBox(), box = await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return { x: r.x, y: r.y, height: r.height }; });
    check("the cursor is on that setting's control", !!at.tag && at.tag !== "BODY" && Math.abs(box.y + box.height / 2 - (rowBox.y + rowBox.height / 2)) < 40, { at, rowBox, box });
    return settingsClip(page, DESKTOP);
  }, { noWide: true });
  await fs.writeFile(join(out, "settings-tabs.json"), JSON.stringify(checks, null, 2));
  log(`settings-tabs: ${checks.filter(c => c.ok).length}/${checks.length} checks passed`);
}
