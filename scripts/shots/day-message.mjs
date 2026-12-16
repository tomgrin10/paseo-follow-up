// --only day-message: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["day-message"],
  review: true,
  traits: ["overseer-provider", "seed-audit-billing-email"],
  init: k => { kit = k; },
  run: ({ shoot, call, home }) => dayMessageShots({ shoot, call, home }),
};

/**
 * The daily message (`--only day-message`, invariants 323-325): zero sources first (Regenerate with nothing connected:
 * no reads, no model), then a full message written to daily-message.json (the worker re-reads a file it didn't write),
 * unseen, so the Overseer row wears its dot in the sidebar view and on Home; then Home's Overseer pane drawing it, and
 * the chat card in the Overseer's chat. Every string and number is invented.
 */
async function dayMessageShots({ shoot, call, home }) {
  const { DESKTOP, PHONE, openHome, scrollsSideways, seedFullDay, until } = kit;
  const visible = l => l.filter({ visible: true }).first();
  await call("follow.overseer-start", {});
  // Zero sources: with Compass off the day reads nothing and calls no model (it gates the reads, not Regenerate), so the
  // message is built from GitHub and the workspaces alone, as on a host with no source connected.
  await call("follow.set-feature", { id: "compass", on: false });
  const r = await call("follow.regenerate-day", {});
  if (r.state !== "started") throw new Error(`regenerate-day answered ${r.state}`);
  let zero = null;
  await until("the zero-source message", async () => { const d = await call("follow.daily-message", {}); zero = d.message; return !d.running && !!zero; }, { tries: 240, every: 250 });
  if (zero.sources.some(x => x !== "GitHub") || zero.actions !== null) throw new Error(`zero sources read something: ${JSON.stringify({ sources: zero.sources, actions: zero.actions })}`);
  const pane = (size, wait) => async page => {
    await openHome(page); if (size) await page.setViewportSize(size);
    await visible(page.getByRole("button", { name: /^Assistant\. / })).click();
    await visible(wait(page)).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
    if (await scrollsSideways(page)) throw new Error("the day message scrolls sideways");
  };
  for (const theme of ["light", "dark"]) {
    await shoot(`day-message-zero-${theme}`, DESKTOP, theme, pane(null, page => page.getByText(zero.headline, { exact: true })));
    await shoot(`day-message-zero-phone-${theme}`, PHONE, theme, pane(PHONE, page => page.getByText(zero.headline, { exact: true })));
  }
  await call("follow.set-feature", { id: "compass", on: true });
  const full = await seedFullDay({ call, home, now: Date.parse(zero.createdAt) + 60_000 });
  // The dot, before anything opens the message: the sidebar view (desktop) and Home's row (desktop and phone).
  const dotted = page => visible(page.getByRole("button", { name: /^Assistant\. Unread today/ }));
  for (const theme of ["light", "dark"]) {
    await shoot(`day-message-dot-sidebar-${theme}`, DESKTOP, theme, async page => {
      // A window open behind another one at 09:00 (visible, not focused): Home's default pane shows the message but
      // nobody is looking, so the dot stays (useSeenOnShow). The pane opened on purpose reads it below.
      await page.addInitScript(() => { Document.prototype.hasFocus = () => false; });
      await page.goto(`${kit.ORIGIN}/settings/sidebar`);
      await page.getByText("Default view", { exact: true }).first().click();
      await page.getByText("Follow-up: Needs you", { exact: true }).last().click();
      await openHome(page);
      await page.getByTestId("plugin-sidebar-view").getByTestId("follow-up-day-dot").first().waitFor({ timeout: 60_000 });
      // Longer than the dwell (SEEN_DWELL_MS), so a read that shouldn't happen would have.
      await page.waitForTimeout(2500);
      if ((await call("follow.daily-message", {})).seenAt) throw new Error("Home's default pane in an unfiltered window marked the message read");
    });
    await shoot(`day-message-dot-home-phone-${theme}`, PHONE, theme, async page => { await openHome(page); await page.setViewportSize(PHONE); await dotted(page).waitFor({ timeout: 60_000 }); await page.waitForTimeout(600); });
  }
  if ((await call("follow.daily-message", {})).seenAt) throw new Error("showing the row marked the message read");
  for (const theme of ["light", "dark"]) {
    await shoot(`day-message-full-${theme}`, DESKTOP, theme, pane(null, page => page.getByText("Take the retry bug before Thursday")));
    await shoot(`day-message-full-phone-${theme}`, PHONE, theme, pane(PHONE, page => page.getByText("Take the retry bug before Thursday")));
  }
  if (!(await call("follow.daily-message", {})).seenAt) throw new Error("opening the message didn't mark it read");
  // The chat card: Regenerate's first message of the day was appended to the loaded Overseer's chat (DayTimeline).
  // Desktop: Enter on the Overseer's row opens its chat (the-selected-workspace-opens-with-enter); the phone opens the
  // same chat's address at its own size.
  let chatUrl = null;
  for (const [name, size] of [["card", DESKTOP], ["card-phone", PHONE]]) for (const theme of ["light", "dark"]) {
    await shoot(`day-message-${name}-${theme}`, size, theme, async page => {
      if (!chatUrl) {
        await openHome(page);
        await visible(page.getByRole("button", { name: /^Assistant\. / })).focus(); await page.keyboard.press("Enter");
        await visible(page.getByRole("link", { name: /Open today's message$/ })).waitFor({ timeout: 60_000 });
        chatUrl = page.url();
      } else await page.goto(chatUrl);
      await page.setViewportSize(size);
      await visible(page.getByRole("link", { name: /Open today's message$/ })).waitFor({ timeout: 60_000 });
      await page.waitForTimeout(800);
    });
  }
}
