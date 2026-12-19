// --only assistant-action-pending: the pinned Assistant row while the Assistant's open card is an action (#999,
// invariant 1064 assistant-cards-pend-everywhere).
import { writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["assistant-action-pending"],
  review: true,
  paseo: 16,
  traits: ["overseer-provider"],
  init: k => { kit = k; },
  run: ({ shoot, call, home, out }) => actionPendingShots({ shoot, call, home, out }),
};

/**
 * assistant-action-pending: the Assistant ends its turn with an open action (needs_you kind action), and the shots show
 * its pinned row on Home and in Paseo's sidebar view ("Follow-up: Needs you"), at the base desktop size (both side by
 * side) and the phone size (Home's list, then the sidebar drawer), light and dark. Each shot logs the row's line and writes the
 * rows' boxes to aap-boxes.json for the review marks. It asserts nothing about the line, so the same scene renders the
 * before (an idle row) on an older checkout. Fictional text only.
 */
async function actionPendingShots({ shoot: shootAny, call, home, out }) {
  const { BASE, VIEW, ORIGIN, PHONE, log, openHome, setDaemonClock } = kit;
  const init = { init: `try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch {}`, noWide: true };
  const shoot = (name, vp, theme, drive) => shootAny(`aap-${name}-${theme}`, vp, theme, drive, init);
  const boxes = {};
  const started = await call("follow.overseer-start", {});
  const scripts = JSON.parse(await fs.readFile(join(home, "fixture-scripts.json"), "utf8").catch(() => "{}"));
  const ask = "Rotate the staging token for acme-billing";
  scripts[`agent:${started.agentId}`] = [{ rpc: "follow.needs-you", input: { kind: "action", ask } }];
  await fs.writeFile(join(home, "fixture-scripts.json"), JSON.stringify(scripts));
  await call("follow.overseer-ask", { text: "Can the billing deploy go out today?" });
  const inboxFile = join(home, "plugin-data", "follow-up", "inbox.json");
  for (let i = 0; !(await fs.readFile(inboxFile, "utf8").catch(() => "")).includes(ask); i++) { if (i > 120) throw new Error("the Assistant's action never reached the inbox"); await new Promise(r => setTimeout(r, 250)); }
  // Past the inbox list's freshness window, so the list carries the Assistant's new row.
  await setDaemonClock(BASE + VIEW + 10_000);

  const sidebarView = async page => {
    await page.goto(`${ORIGIN}/settings/sidebar`);
    await page.getByText("Default view", { exact: true }).first().click();
    await page.getByText("Follow-up: Needs you", { exact: true }).last().click();
  };
  /** Every visible "Assistant. …" row: its surface, its accessible line and its box. */
  const rows = page => page.evaluate(() => [...document.querySelectorAll('[role="button"][aria-label^="Assistant. "]')].flatMap(el => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.right <= 0 || r.left >= innerWidth) return [];
    return [{ where: el.closest('[data-testid="plugin-sidebar-view"]') ? "sidebar" : "home", label: el.getAttribute("aria-label"), x: r.left, y: r.top, width: r.width, height: r.height }];
  }));
  const record = async (page, name) => {
    await page.waitForTimeout(1200);
    const found = await rows(page);
    boxes[name] = found;
    log(`assistant-action-pending: ${name}: ${found.map(f => `${f.where} "${f.label}"`).join(" | ") || "no Assistant row"}`);
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) kit.failures.push(`assistant-action-pending: ${name} scrolls sideways`);
  };
  const desktop = kit.BASE_DESKTOP;
  for (const theme of ["light", "dark"]) {
    await shoot("1440", desktop, theme, async page => {
      await sidebarView(page); await openHome(page);
      await page.getByRole("button", { name: /^Assistant\. / }).first().waitFor({ timeout: 60_000 });
      await record(page, `1440-${theme}`);
    });
    await shoot("phone-home", PHONE, theme, async page => {
      await sidebarView(page); await openHome(page); await page.setViewportSize(PHONE);
      await page.getByRole("button", { name: /^Assistant\. / }).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await record(page, `phone-home-${theme}`);
    });
    await shoot("phone-sidebar", PHONE, theme, async page => {
      await sidebarView(page); await openHome(page); await page.setViewportSize(PHONE); await page.waitForTimeout(400);
      // Paseo's phone header: Home's leading button goes back to Paseo's root, whose menu button opens the drawer.
      const view = page.getByTestId("plugin-sidebar-view").filter({ visible: true }).first();
      for (let i = 0; i < 3 && !await view.isVisible().catch(() => false); i++) {
        const lead = await page.evaluate(() => [...document.querySelectorAll('[role="button"], button')].map(b => b.getBoundingClientRect()).filter(r => r.width && r.top < 100 && r.left < 120)
          .map(r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }))[0] ?? null);
        if (!lead) break;
        await page.mouse.click(lead.x, lead.y); await page.waitForTimeout(1200);
      }
      await view.getByRole("button", { name: /^Assistant\. / }).first().waitFor({ timeout: 60_000 });
      await record(page, `phone-sidebar-${theme}`);
    });
  }
  writeFileSync(join(out, "aap-boxes.json"), JSON.stringify(boxes, null, 2) + "\n");
}
