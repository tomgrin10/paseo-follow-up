// --only workspace-labels: a Paseo workspace label stays off an item row (an-item-row-never-shows-workspace-labels).
// acme-tide-charts asks Q1 with its PR open; acme-harbor-maps just works. Both carry the label "Scheduled" (an invented
// name, standing in for a label another plugin sets). Home at desktop width, light and dark, with the asking row
// selected so its pane's header shows, and the header label's hover drawn; Home on a phone, dark. Every name and number
// is invented. Needs Paseo's workspace labels (HARNESS_PASEO=0.16 runs the ~/.local CLI).

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
const LABEL = { name: "Scheduled", color: "blue" };
const ok = name => ({ name, status: "COMPLETED", conclusion: "SUCCESS" });

export default {
  names: ["workspace-labels"],
  paseo: 16,
  review: true,
  init: k => { kit = k; },
  states: () => {
    const { rpc, think, bash } = kit;
    const ask = (title, question, options) => rpc("follow.ask-question", { title, question, options: options.map((label, i) => ({ letter: "ABC"[i], label })), recommend: "A" });
    return [
      { key: "wl-tide", project: "app", title: "acme-tide-charts", minute: 140, prompt: "ACME-731: draw tide charts for each harbor.", waitFor: "running", flag: false,
        steps: [rpc("follow.enroll", { goal: "ACME-731 Tide charts per harbor" }), rpc("follow.register-pr", { repo: "example/app", number: 734, stack: "Tide charts" }),
          ask("Chart range", "Show the next 3 days of tides or the next 7?", ["3 days", "7 days"]),
          think("Q1 sets the range; the parser works either way."), bash("pnpm test tides", "pass 14"), { hold: true }] },
      { key: "wl-harbor", project: "web", title: "acme-harbor-maps", minute: 146, prompt: "ACME-736: harbor maps with berth numbers.", waitFor: "running", flag: false,
        steps: [rpc("follow.enroll", { goal: "ACME-736 Harbor maps" }), think("Berths first, then the legend."), bash("pnpm test maps", "pass 6"), { hold: true }] },
    ];
  },
  pulls: () => ({ 734: { title: "ACME-731: Tide charts per harbor", state: "OPEN", author: "dana", reviewers: ["ravi"], checks: [ok("lint"), ok("test")] } }),
  run: ctx => workspaceLabelShots(ctx),
};

/** The browser draws a `title` outside the page, so the shot reads the hovered label's DOM title and draws it beside it. */
async function drawTitle(page, locator) {
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(400);
  const title = await locator.evaluate(n => n.closest("[title]")?.getAttribute("title") ?? n.querySelector("[title]")?.getAttribute("title") ?? null);
  if (!title) return null;
  await page.evaluate(({ title, x, y }) => {
    const tip = document.createElement("div");
    tip.setAttribute("data-harness", "drawn-title");
    tip.textContent = title;
    Object.assign(tip.style, { position: "fixed", left: `${Math.max(8, Math.min(x, innerWidth - 340))}px`, top: `${y}px`, maxWidth: "330px", padding: "4px 8px", font: "12px system-ui, sans-serif",
      color: "#1f1f1f", background: "#f7f7f7", border: "1px solid #a0a0a0", borderRadius: "3px", boxShadow: "0 2px 6px rgba(0,0,0,0.25)", zIndex: 99999, pointerEvents: "none" });
    document.body.appendChild(tip);
  }, { title, x: box.x + 4, y: box.y + box.height + 8 });
  return title;
}

async function workspaceLabelShots({ shoot: shootAny, call, seeded }) {
  const { DESKTOP, PHONE, inboxTicks, log, openHome, until } = kit;
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } }, noWide: true });
  const tide = seeded.workspaces.find(w => w.key === "wl-tide"), harbor = seeded.workspaces.find(w => w.key === "wl-harbor");
  await until("acme-tide-charts asks Q1", async () => {
    await call("follow.refresh", {});
    const w = (await call("follow.list", {})).workspaces.find(x => x.id === tide.workspaceId);
    return !!w?.questions.some(q => !q.answer && !q.closed);
  }, { tries: 120, every: 500 });
  const client = kit.client;
  if (typeof client?.setWorkspaceLabel !== "function") throw new Error("workspace-labels: this Paseo has no workspace labels (run with HARNESS_PASEO=0.16)");
  for (const w of [tide, harbor]) await client.setWorkspaceLabel({ workspaceId: w.workspaceId, label: LABEL, assigned: true });
  await inboxTicks(null, 1);
  const visible = l => l.filter({ visible: true }).first();
  const home = async page => {
    await openHome(page);
    for (const t of ["acme-tide-charts", "acme-harbor-maps"]) await visible(page.locator('[id^="follow-up-row-"]').filter({ hasText: t })).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1200);
    const rows = await page.evaluate(() => [...document.querySelectorAll('[id^="follow-up-row-"]')].filter(el => el.getClientRects().length).map(el => el.textContent ?? "").filter(t => /acme-(tide|harbor)/.test(t)));
    log(`workspace-labels: rows ${JSON.stringify(rows.map(r => r.slice(0, 200)))}`);
  };
  for (const theme of ["light", "dark"]) await shoot(`workspace-labels-desktop-${theme}`, { ...DESKTOP, height: 960 }, theme, async page => {
    await home(page);
    await visible(page.locator('[id^="follow-up-row-"]').filter({ hasText: "acme-tide-charts" })).click({ position: { x: 80, y: 12 } });
    await page.waitForTimeout(1500);
    const head = page.getByTestId("follow-up-workspace-labels");
    if (await head.count()) log(`workspace-labels: header hover "${await drawTitle(page, visible(head).getByText(LABEL.name))}"`);
    else log("workspace-labels: the header shows no labels");
    page.keepPointer = true;
  });
  await shoot("workspace-labels-phone-dark", PHONE, "dark", async page => { await home(page); await page.setViewportSize(PHONE); await page.waitForTimeout(800);
    await visible(page.locator('[id^="follow-up-row-"]').filter({ hasText: "acme-tide-charts" })).evaluate(n => n.scrollIntoView({ block: "center" })); await page.waitForTimeout(600); });
}
