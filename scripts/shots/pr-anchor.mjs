// --only pr-anchor: a PR link's preview opens against the link (invariants 461, 1015; 2026-12-17, the developer: "make
// it be next to the link").
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["pr-anchor"],
  review: true,
  traits: ["prs-api", "reviewer-ravi"],
  // The side panel beside the chat (header_button_opens "side") needs Paseo 0.19: HARNESS_PASEO=0.16.
  paseo: 16,
  init: k => { kit = k; },
  // The Needs-you card with its PR link (#246): the review-mode workspace pr-hover uses.
  states: () => kit.REVIEW_MODE_STATES.slice(0, 1),
  run: ({ shoot, call, seeded, out }) => prAnchorShots({ shoot, call, seeded, out }),
};

/**
 * The Needs-you card's #246 chip ("Add reviewers to #246") in the workspace view (`pa-card-*`) and the #246 link in the
 * Follow-up side panel docked beside the chat (`pa-panel-*`), hovered at 1440 and 2560, light and dark, with the preview
 * open. Writes pr-anchor.json: each shot's link and preview boxes (CSS pixels), the gap between them, and whether they
 * touch (invariant 1015).
 */
async function prAnchorShots({ shoot, call, seeded, out }) {
  const { REVIEW_MODE_STATES, actPlanned, openChat } = kit;
  const results = [];
  const audit = REVIEW_MODE_STATES[0];
  const agent = (seeded.workspaces.find(w => w.key === audit.key) ?? seeded.workspaces.find(w => w.title === audit.title))?.agentId;
  if (!agent) throw new Error("pr-anchor: the review-mode workspace wasn't seeded");
  const view = await call("follow.pr-inbox", { fresh: true, wait: true });
  for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt });
  const visible = l => l.filter({ visible: true }).first();
  const preview = page => visible(page.locator("[data-follow-pr-preview]"));
  const links = page => page.locator('a[href="https://github.com/example/app/pull/246"], [role="link"][aria-label="Open pull request #246"]').filter({ visible: true });
  // The card's chip: the "#246" in "Add reviewers to #246"; the panel's: the rightmost #246 link (the chat is on its left).
  const pick = async (page, which) => {
    if (which === "card") { const chip = visible(page.getByText("#246", { exact: true })); if (await chip.count()) return chip; }
    let best = null, bx = which === "card" ? Infinity : -Infinity;
    for (const l of await links(page).all()) { const b = await l.boundingBox(); if (b && (which === "card" ? b.x < bx : b.x > bx)) { bx = b.x; best = l; } }
    return best;
  };
  // The header's icon button, not the Follow-up tab (header-button.mjs's press).
  const press = async page => {
    const all = page.getByRole("button", { name: "Follow-up", exact: true }).filter({ visible: true });
    for (let i = 0; i < await all.count(); i++) { const box = await all.nth(i).boundingBox(); if (box && box.width < 60 && box.y < 80) return all.nth(i).click(); }
    throw new Error("no header button");
  };
  const open = async (page, vp) => {
    await page.setViewportSize(vp); await openChat(page, audit.title, audit.prompt);
    await press(page);
    await visible(page.getByRole("link", { name: "Open pull request #246" }).or(page.getByText("#246", { exact: true }))).waitFor({ timeout: 60_000 });
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.mouse.move(2, 2); await page.waitForTimeout(800);
  };
  const boxes = async (page, link) => {
    const lb = await link.boundingBox().catch(() => null);
    const pb = await preview(page).boundingBox({ timeout: 500 }).catch(() => null);
    const gap = lb && pb ? Math.max(pb.y - (lb.y + lb.height), lb.y - (pb.y + pb.height), pb.x - (lb.x + lb.width), lb.x - (pb.x + pb.width), 0) : null;
    return { link: lb, preview: pb, gap, touches: gap !== null && gap <= 3 };
  };
  const SIZES = [["1440", { width: 1440, height: 900 }], ["2560", { width: 2560, height: 1440 }]];
  for (const which of ["card", "panel"]) {
    await actPlanned(call, agent, "set_display", { values: { header_button_opens: which === "panel" ? "side" : "view" } });
    for (const theme of ["light", "dark"]) for (const [label, vp] of SIZES) await shoot(`pa-${which}-${label}-${theme}`, vp, theme, async page => {
      page.keepPointer = true; page.keepFocus = true;
      await open(page, vp);
      const link = await pick(page, which);
      for (let i = 0; i < 4; i++) { await page.mouse.move(2, 2); await page.waitForTimeout(500); await link.hover(); if (await preview(page).waitFor({ timeout: 4000 }).then(() => true, () => false)) break; }
      await page.getByText(/^A short change|^Moves the|^Webhook deliveries/).filter({ visible: true }).first().waitFor({ timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(500);
      results.push({ shot: `pa-${which}-${label}-${theme}`, ...await boxes(page, link), vp });
    }, { noWide: true });
  }
  await actPlanned(call, agent, "set_display", { values: { header_button_opens: "view" } });
  await fs.writeFile(join(out, "pr-anchor.json"), JSON.stringify({ results }, null, 2));
}
