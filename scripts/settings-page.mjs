// Follow-up's settings page for the browser scripts: its address, when it stands on a page, and how to crop to it.
// The page is Follow-up's own Paseo screen (client/settings-screens.ts); Paseo's plugin page holds a button there.

/** `category` is an id of shared/settings-nav.ts; none: the page last opened there (a phone's list of pages). */
export const settingsPageUrl = (origin, serverId, category) => `${origin}/h/${serverId}/plugin/follow-up/surface/follow-up-settings${category ? `?param.page=${category}` : ""}`;
/** Paseo's plugin page for Follow-up. */
export const settingsDoorUrl = (origin, serverId) => `${origin}/settings/hosts/${serverId}/plugins/follow-up/projects`;

/** The button of a page in the list on the left (a computer). */
export const settingsPageButton = (page, category) => page.getByTestId(`follow-up-settings-${category}`).filter({ visible: true }).first();
/** A phone's row back to the list, over an open page. */
export const settingsBack = page => page.getByRole("button", { name: /^Back to settings from / }).filter({ visible: true }).first();

/** Opens settings on a page and waits until it stands there. */
export async function gotoSettingsPage(page, { origin, serverId, category }) {
  await page.goto(settingsPageUrl(origin, serverId, category));
  if (page.viewportSize().width < 768) await settingsBack(page).waitFor();
  else await page.locator(`[data-testid="follow-up-settings-${category}"][aria-current="page"]`).filter({ visible: true }).first().waitFor();
}

/** A crop to the settings page alone: Paseo's sidebar beside it names the machine. A phone's picture is all ours. */
export async function settingsClip(page, vp = page.viewportSize()) {
  if (vp.width < 768) return undefined;
  const box = await page.getByTestId("follow-up-settings-page").filter({ visible: true }).first().boundingBox({ timeout: 15_000 });
  if (!box) throw new Error("no settings page to crop to");
  const x = Math.max(0, Math.floor(box.x));
  return { x, y: 0, width: vp.width - x, height: vp.height };
}
/** The plugin page's button to the settings page. A Follow-up before 2.13 has none and draws its settings right there. */
export const settingsDoor = page => page.getByRole("button", { name: "Open settings", exact: true }).filter({ visible: true }).first();
