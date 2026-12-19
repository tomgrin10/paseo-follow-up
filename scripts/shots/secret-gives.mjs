// --only secret-gives (invariant 1020, docs/cards.md#a-secret): a tracked workspace's main agent made a staging
// password and gives it with a show_card block `secret`, so the workspace view's card shows "STAGING_DB_PASSWORD ·
// hidden" with an eye and Copy. The side panel beside the chat at 1440 and a 390x844 phone, light and dark, hidden and
// then revealed (the eye pressed). Every name and value is invented.
import { randomBytes } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

const TITLE = "acme-staging-rotate";
const PROMPT = "EX-412: rotate the staging database password and update the deploy script.";
const NAME = "STAGING_DB_PASSWORD";
const VALUE = "Xq7v-acme-staging-9Lm2pR4tW8";

export default {
  names: ["secret-gives"],
  review: true,
  init: k => { kit = k; },
  states: () => {
    const { rpc, msg } = kit;
    return [{ key: "sg-rotate", project: "app", title: TITLE, minute: 90, prompt: PROMPT,
      steps: [rpc("follow.enroll", { goal: "EX-412 Rotate the staging database password" }), msg("Rotated the staging password; the deploy script reads it from the store now.")] }];
  },
  run: ({ shoot, call, seeded }) => shots({ shoot, call, seeded }),
};

async function shots({ shoot: shootAny, call, seeded }) {
  const { BASE_DESKTOP, DESKTOP, PHONE, failures, log, openHome, openChat } = kit;
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const ws = seeded.workspaces.find(w => w.key === "sg-rotate");
  // The agent made the value in a shell, in a file of its own in the temp folder.
  const from = join(tmpdir(), `acme-pw-${randomBytes(4).toString("hex")}.txt`);
  await writeFile(from, `${VALUE}\n`, { mode: 0o600 });
  const reply = await call("follow.show", { agentId: ws.agentId, id: "staging-pw", title: "New staging database password", blocks: [
    { type: "text", md: "Rotated the staging password. The deploy script reads it from the store; the old one stops working tonight." },
    { type: "secret", name: NAME, from },
  ] });
  await rm(from, { force: true });
  log(`secret-gives: ${JSON.stringify(reply)}`);
  if (JSON.stringify(reply).includes(VALUE)) failures.push("secret-gives: the reply carries the value");

  const name = page => page.getByText(NAME, { exact: true }).filter({ visible: true }).first();
  const eye = page => page.getByRole("button", { name: `Show ${NAME}` }).filter({ visible: true }).first();
  const value = page => page.getByText(VALUE, { exact: true }).filter({ visible: true }).first();
  const settle = async (page, shot) => {
    page.keepPointer = true; await name(page).evaluate(el => el.scrollIntoView({ block: "center" })); await page.mouse.move(Math.round(page.viewportSize().width / 2), 6); await page.waitForTimeout(800);
    if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) failures.push(`secret-gives: ${shot} scrolls sideways`);
  };
  const reveal = async (page, shot) => {
    if (await value(page).count()) failures.push(`secret-gives: ${shot}: the value shows before the eye is pressed`);
    await eye(page).click({ timeout: 30_000 });
    await value(page).waitFor({ timeout: 30_000 }).catch(() => failures.push(`secret-gives: ${shot}: the eye showed no value`));
  };
  // Every icon explained on hover: Copy's title, drawn as the browser draws a tooltip (headless Chromium draws none,
  // as prs-drafts does), and the button's own "Copied" right after a press.
  const openPanel = async page => {
    await page.setViewportSize({ ...DESKTOP, height: BASE_DESKTOP.height }); await openHome(page); await openChat(page, TITLE, PROMPT);
    await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
    await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
    await name(page).waitFor({ timeout: 60_000 });
  };
  const copy = page => page.getByRole("button", { name: `Copy ${NAME}` }).filter({ visible: true }).first();
  await shoot("sg-copy-tip-1440-light", { ...DESKTOP, height: BASE_DESKTOP.height }, "light", async page => {
    await openPanel(page); await settle(page, "sg-copy-tip-1440-light"); await copy(page).hover();
    const tip = await copy(page).evaluate(button => {
      const host = button.closest("[title]"); const tip = host?.getAttribute("title");
      if (!tip) return null;
      const r = button.getBoundingClientRect(); const box = document.createElement("div");
      box.textContent = tip;
      Object.assign(box.style, { position: "fixed", left: `${Math.min(r.left, window.innerWidth - 120)}px`, top: `${r.bottom + 6}px`, zIndex: "99999", font: "12px system-ui, sans-serif", padding: "3px 7px", background: "#fffff6", color: "#111", border: "1px solid #767676", boxShadow: "1px 2px 4px rgba(0,0,0,.25)", whiteSpace: "nowrap", pointerEvents: "none" });
      document.body.appendChild(box);
      return tip;
    });
    log(`secret-gives: Copy's tooltip ${JSON.stringify(tip)}`);
    if (tip !== "Copy value") failures.push(`secret-gives: Copy's tooltip is ${JSON.stringify(tip)}, not "Copy value"`);
  });
  await shoot("sg-copied-1440-light", { ...DESKTOP, height: BASE_DESKTOP.height }, "light", async page => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
    await openPanel(page); await settle(page, "sg-copied-1440-light");
    await copy(page).click();
    await page.getByRole("button", { name: "Copied" }).filter({ visible: true }).first().waitFor({ timeout: 1400 }).catch(() => failures.push("secret-gives: Copy didn't say Copied"));
    await page.mouse.move(Math.round(page.viewportSize().width / 2), 6);
  });
  for (const theme of ["light", "dark"]) {
    for (const shown of [false, true]) {
      const panel = `sg-panel-1440-${theme}-${shown ? "shown" : "hidden"}`;
      await shoot(panel, { ...DESKTOP, height: BASE_DESKTOP.height }, theme, async page => {
        await page.setViewportSize({ ...DESKTOP, height: BASE_DESKTOP.height }); await openHome(page); await openChat(page, TITLE, PROMPT);
        await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
        await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
        await name(page).waitFor({ timeout: 60_000 });
        if (shown) await reveal(page, panel);
        await settle(page, panel);
      });
      const phone = `sg-phone-${theme}-${shown ? "shown" : "hidden"}`;
      await shoot(phone, PHONE, theme, async page => {
        await openHome(page); await page.setViewportSize(PHONE);
        // A finished workspace may sit in a folded section: find it by search, as the developer would.
        await page.getByPlaceholder(/^Search/).filter({ visible: true }).first().fill(TITLE); await page.waitForTimeout(800);
        await page.getByRole("button", { name: new RegExp(`^${TITLE}`) }).filter({ visible: true }).first().getByText(TITLE, { exact: true }).first().click({ timeout: 30_000 });
        await name(page).waitFor({ timeout: 60_000 });
        if (shown) { await name(page).scrollIntoViewIfNeeded(); await reveal(page, phone); }
        await settle(page, phone);
      });
    }
  }
}
