// --only reply-everywhere (everything-in-needs-you-takes-a-reply, a-reply-never-carries-a-secret): Reply on every kind of
// Needs-you row and on a shown card. A secret request with a long reason, a card, a permission, a merge and an install
// request; wide (Home's pane), the side panel and a 390x844 phone, light and dark: at rest, open with words, a pasted
// key, and after the send. `--re-before` shoots the same rows on main (names start before-re-), where no Reply opens.
// Every name and value is invented.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

let kit;
/** A desktop drive's window: DESKTOP's width at that moment, so a wide copy is drawn wide (scripts/screenshots.mjs `shoot`). */
const fit = (page, vp) => page.setViewportSize(vp.width < 768 ? vp : { width: kit.DESKTOP.width, height: Math.max(vp.height, kit.DESKTOP.height) });
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const TESTS = { key: "re-tests", project: "app", title: "acme-invoice-tests", minute: 91, prompt: "EX-611: run the invoice tests against the provider's test mode.",
  steps: [rpc("follow.enroll", { goal: "EX-611 Invoice tests in test mode" }), msg("The invoice suite is ready. It needs the test-mode key to run.")] };
const PERM = { key: "re-perm", project: "web", title: "acme-report-backfill", minute: 93, prompt: "EX-612: backfill last month's reports.", waitFor: "permission",
  steps: [rpc("follow.enroll", { goal: "EX-612 Backfill reports" }), msg("The dry run is clean. Running it on staging needs your permission."),
    { permission: { name: "Bash", title: "Run the report backfill on staging", input: { command: "pnpm reports:backfill --env staging --month 2026-11" } } }] };
const DOCS = { key: "re-docs", project: "web", title: "acme-api-guide", minute: 12, prompt: "EX-613: update the API guide for the export endpoint.",
  steps: [rpc("follow.enroll", { goal: "EX-613 API guide" }), ...["Ask Ravi to link the guide from the dashboard", "Remove the old export page once customers moved"].map(title => rpc("follow.obligation", { title, status: "waiting", evidence: "", enable_follow_up: false })), msg("Guide updated. Two follow-ups recorded.")] };
const WHY = "Run the invoice tests against the provider's test mode. The suite creates and refunds twelve test invoices, checks the webhook for each one, and deletes them at the end, so nothing is left behind in the account";
const WORDS = "Why do you need this one? The sandbox key should be enough.";
// Assembled here so no scanner reads a key in this file.
const FAKE_KEY = ["sk", "_test_", "exampleexample0123"].join("");

export default {
  names: ["reply-everywhere"],
  review: true,
  paseo: 21,
  traits: ["needs-you-states", "overseer-provider"],
  init: k => { kit = k; },
  states: () => [TESTS, PERM, DOCS, kit.MERGE_CLICK_STATES.find(w => w.key === "mc-receipts")],
  run: ({ shoot, call, seeded, home }) => shots({ shoot, call, seeded, dataHome: home }),
};

async function shots({ shoot: shootAny, call, seeded, dataHome }) {
  const { DESKTOP, PHONE, actPlanned, failures, log, openHome, openChat, pick, briefSinceQueue, clockFile, setDaemonClock, until } = kit;
  const before = process.argv.includes("--re-before");
  const tag = before ? "before-re" : "re";
  const shoot = (name, vp, theme, drive, extra = {}) => shootAny(`${tag}-${name}-${theme}`, vp, theme, drive, {
    init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } }, ...extra });
  const ws = key => seeded.workspaces.find(w => w.key === key);
  const tests = ws("re-tests");
  await call("follow.agent-act", { agentId: tests.agentId, tool: "request_secrets", args: { why: WHY, secrets: [{ name: "ACME_TEST_KEY", label: "Test-mode key" }] } });
  await call("follow.show", { agentId: tests.agentId, id: "plan", title: "Invoice test plan", blocks: [{ type: "list", items: [{ state: "done", text: "Create and refund twelve invoices" }, { state: "running", text: "Check each webhook" }, { state: "todo", text: "Delete the test data" }] }] });
  await actPlanned(call, tests.agentId, "set_up_send_to_paseo", { action: "install" }).catch(e => failures.push(`reply-everywhere: the install request: ${e.message}`));
  const merge = pick("mc-receipts");
  const wide = { ...DESKTOP, width: 1440, height: 1000 };
  const one = l => l.filter({ visible: true }).first();
  const row = page => one(page.getByText(/^ACME_TEST_KEY/));
  const link = (page, about) => one(page.getByRole("button", { name: about }));
  const SECRET = /^Reply about ACME_TEST_KEY/, CARD = /^Reply about Invoice test plan/, PERMIT = /^Deny Run the report backfill on staging and reply/, MERGE = /^Reply about .*255/, INSTALL = /^Reply about Install and start/;
  const field = page => one(page.getByLabel(/^Your reply about/));
  const settle = async (page, name) => {
    page.keepPointer = true; page.keepFocus = true; await page.mouse.move(Math.round(page.viewportSize().width / 2), 6); await page.waitForTimeout(700);
    if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) failures.push(`reply-everywhere: ${name} scrolls sideways`);
    log(`${name}: ${JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("[aria-label]")].filter(e => /^(Reply about|Your reply about|Deny .* and reply)/.test(e.getAttribute("aria-label")) && e.getClientRects().length).map(e => { const r = e.getBoundingClientRect(); return [e.getAttribute("aria-label").slice(0, 60), Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; })))}`);
  };
  const open = async (page, about, words) => {
    if (before) return;
    const l = link(page, about); await l.waitFor({ timeout: 30_000 }); await l.scrollIntoViewIfNeeded(); await l.click(); await field(page).waitFor({ timeout: 10_000 });
    if (words) await field(page).fill(words);
  };
  const cancel = async page => { const x = one(page.getByRole("button", { name: "Close the reply without sending" })); if (await x.count()) await x.click(); };
  const panel = async (page, w) => { await fit(page, wide); await openChat(page, w.title, w.prompt); await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
    await one(page.getByText("Follow-up: open in the side panel")).waitFor(); await page.keyboard.press("Enter"); };
  const home = async (page, w, vp) => { await openHome(page); await fit(page, vp); await openHomeRow(page, w.title); };
  for (const theme of ["light", "dark"]) {
    await shoot("home-rows", wide, theme, async page => { await fit(page, wide); await openHome(page); await one(page.getByText(/^Install and start Send to Paseo/)).waitFor({ timeout: 60_000 }); await settle(page, "home-rows"); });
    await shoot("home-install-open", wide, theme, async page => { await fit(page, wide); await openHome(page); await one(page.getByText(/^Install and start Send to Paseo/)).waitFor({ timeout: 60_000 }); await open(page, INSTALL, WORDS); await settle(page, "home-install-open"); });
    await shoot("home-secret", wide, theme, async page => { await home(page, tests, wide); await row(page).waitFor({ timeout: 60_000 }); await settle(page, "home-secret"); });
    await shoot("panel-secret", wide, theme, async page => { await panel(page, TESTS); await row(page).waitFor({ timeout: 60_000 }); await settle(page, "panel-secret"); });
    await shoot("panel-secret-open", wide, theme, async page => { await panel(page, TESTS); await row(page).waitFor({ timeout: 60_000 }); await open(page, SECRET, WORDS); await settle(page, "panel-secret-open"); });
    await shoot("panel-card", wide, theme, async page => { await panel(page, TESTS); await one(page.getByText("Invoice test plan")).waitFor({ timeout: 60_000 }); await open(page, CARD, "Keep two of the twelve invoices, Dana wants to see them."); await one(page.getByRole("button", { name: "Send reply" })).scrollIntoViewIfNeeded(); await settle(page, "panel-card"); });
    await shoot("panel-key", wide, theme, async page => { await panel(page, TESTS); await row(page).waitFor({ timeout: 60_000 }); await open(page, SECRET, `here it is ${FAKE_KEY}`); await settle(page, "panel-key"); });
    await shoot("panel-merge", wide, theme, async page => { await panel(page, merge); await one(page.getByText("#255 is approved")).waitFor({ timeout: 60_000 }); await open(page, MERGE, "Hold this until the docs are in."); await settle(page, "panel-merge"); await cancel(page); });
    await shoot("home-permission", wide, theme, async page => { await home(page, ws("re-perm"), wide); await one(page.getByText(/Run the report backfill on staging/)).waitFor({ timeout: 60_000 }); await open(page, PERMIT, "Do October first, it's smaller."); await settle(page, "home-permission"); });
    await shoot("phone-home", PHONE, theme, async page => { await openHome(page); await fit(page, PHONE); await one(page.getByText(/^Install and start Send to Paseo/)).waitFor({ timeout: 60_000 }); await settle(page, "phone-home"); });
    await shoot("phone-secret", PHONE, theme, async page => { await home(page, tests, PHONE); await row(page).waitFor({ timeout: 60_000 }); await settle(page, "phone-secret"); });
    await shoot("phone-secret-open", PHONE, theme, async page => { await home(page, tests, PHONE); await row(page).waitFor({ timeout: 60_000 }); await open(page, SECRET, WORDS); await settle(page, "phone-secret-open"); });
    await shoot("phone-merge", PHONE, theme, async page => { await home(page, merge, PHONE); await one(page.getByText("#255 is approved")).waitFor({ timeout: 60_000 }); await settle(page, "phone-merge"); });
    await shoot("phone-permission", PHONE, theme, async page => { await home(page, ws("re-perm"), PHONE); await one(page.getByText(/Run the report backfill on staging/)).waitFor({ timeout: 60_000 }); await open(page, PERMIT); await settle(page, "phone-permission"); });
    await shoot("phone-card", PHONE, theme, async page => { await home(page, tests, PHONE); const t = one(page.getByText("Invoice test plan")); await t.waitFor({ timeout: 60_000 }); await open(page, CARD); await settle(page, "phone-card"); });
  }
  if (!before) {
  // The send: both rows stay, each says "You replied".
  for (const target of [{ workspaceId: tests.workspaceId, card: "plan" }]) await call("follow.reply-item", { target, words: "Looks right.", replyId: "shots-reply-card" });
  let secretSent = false;
  for (const theme of ["light", "dark"]) await shoot("panel-replied", wide, theme, async page => {
    await panel(page, TESTS); await row(page).waitFor({ timeout: 60_000 });
    // Sent once; every later copy draws the mark the worker keeps.
    if (!secretSent) { secretSent = true; await open(page, SECRET, WORDS); await one(page.getByRole("button", { name: "Send reply" })).click(); await field(page).waitFor({ state: "detached", timeout: 15_000 }).catch(() => failures.push("reply-everywhere: the reply didn't send")); }
    await one(page.getByText(/^You replied · /)).waitFor({ timeout: 15_000 }).catch(() => failures.push(`reply-everywhere: no mark (${theme})`)); await page.waitForTimeout(4500); await settle(page, "panel-replied");
  });
  for (const theme of ["light", "dark"]) await shoot("phone-replied", PHONE, theme, async page => {
    await home(page, tests, PHONE); await row(page).waitFor({ timeout: 60_000 });
    await one(page.getByText(/^You replied · /)).waitFor({ timeout: 15_000 }).catch(() => failures.push(`reply-everywhere: no mark on the phone (${theme})`)); await settle(page, "phone-replied");
  });
  // A card opened large: the mark sits over the reply box that is its form.
  for (const [name, vp] of [["card-large", wide], ["phone-card-large", PHONE]]) for (const theme of ["light", "dark"]) await shoot(name, vp, theme, async page => {
    await panel(page, TESTS); await one(page.getByRole("button", { name: /^More actions for Invoice test plan/ })).click(); await page.getByText("Open large", { exact: true }).filter({ visible: true }).first().click();
    await one(page.getByPlaceholder("Message the agent about this")).waitFor({ timeout: 30_000 }); await fit(page, vp);
    await one(page.getByText(/^You replied · /)).waitFor({ timeout: 15_000 }).catch(() => failures.push(`reply-everywhere: no mark on the large card (${name}, ${theme})`)); await settle(page, name);
  });
  const sent = await call("follow.queue-list", { workspaceId: tests.workspaceId }).catch(() => null);
  log(`reply-everywhere: queue ${JSON.stringify(sent)?.slice(0, 600)}`);
  }
  // Home's other rows: a raised issue nobody is on, and old tasks ("Still needed?"), whose clock moves on last.
  // A fresh install starts with Sources off, and off draws no Nobody's-on-it row.
  await call("follow.set-feature", { id: "compass", on: true });
  // The Assistant reads a reply to an issue nobody is on; with it off that row has no Reply.
  const assistant = await call("follow.overseer-start", {});
  if (!before) await assistantSecret({ shoot, call, agentId: assistant.agentId, wide, one, open, field, settle });
  await fs.writeFile(join(dataHome, "plugin-data", "follow-up", "linear-queue.json"), JSON.stringify(briefSinceQueue()));
  await call("follow.priorities", {}).catch(() => undefined);
  const NOBODY = /^Needs you: ACME-142, nobody's on it/;
  const ASK = /^Reply about Retry failed charges/;
  for (const [name, vp] of [["home-nobody", wide], ["phone-nobody", PHONE]]) for (const theme of ["light", "dark"]) await shoot(name, vp, theme, async page => {
    await openHome(page); await fit(page, vp); const r = one(page.getByLabel(NOBODY)); await r.waitFor({ timeout: 60_000 }); await r.scrollIntoViewIfNeeded();
    if (theme === "light") await open(page, ASK, "Give this to the billing agent."); await settle(page, name); });
  const c = JSON.parse(await fs.readFile(clockFile, "utf8")); await setDaemonClock(Math.round(c.fake + (Date.now() - c.real) * c.rate) + 25 * 86_400_000);
  await until("the old tasks", async () => (await call("follow.still-needed", {})).tasks.length >= 2, { tries: 120, every: 500 });
  for (const [name, vp] of [["home-still", wide], ["phone-still", PHONE]]) for (const theme of ["light", "dark"]) await shoot(name, vp, theme, async page => {
    await openHome(page); await fit(page, vp); const b = one(page.getByRole("button", { name: /^Show the \d+ tasks/ })); await b.waitFor({ timeout: 60_000 }); await b.click();
    await one(page.getByRole("button", { name: "Keep" })).waitFor({ timeout: 10_000 }); if (theme === "light") await open(page, /^Reply about Ask Ravi/, "Ask Dana instead, Ravi is away."); await settle(page, name); });
}

/** The Assistant's own secret (its record, not a workspace's), in its panel: at rest, open with words, and after the send. */
async function assistantSecret({ shoot, call, agentId, wide, one, open, field, settle }) {
  const { PHONE, failures } = kit;
  await call("follow.agent-act", { agentId, tool: "request_secrets", args: { why: "Connect the Slack line, so your messages there reach me", secrets: [{ name: "ACME_SLACK_TOKEN" }] } });
  const ABOUT = /^Reply about ACME_SLACK_TOKEN/;
  const show = async (page, vp) => {
    await page.setViewportSize(kit.BASE_DESKTOP);
    await page.goto(`${kit.ORIGIN}/settings/sidebar`);
    await one(page.getByText("Default view", { exact: true })).click();
    await page.getByText("Follow-up: Needs you", { exact: true }).last().click();
    await kit.openHome(page); await fit(page, vp); await page.waitForTimeout(400);
    const view = page.getByTestId("plugin-sidebar-view").filter({ visible: true }).first();
    for (let i = 0; i < 3 && !await view.isVisible().catch(() => false); i++) {
      const lead = await page.evaluate(() => [...document.querySelectorAll('[role="button"], button')].map(b => b.getBoundingClientRect()).filter(r => r.width && r.top < 100 && r.left < 120)
        .map(r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }))[0] ?? null);
      if (!lead) break;
      await page.mouse.click(lead.x, lead.y); await page.waitForTimeout(1200);
    }
    const row = view.getByRole("button", { name: /^Assistant\. / }).first();
    await row.waitFor({ timeout: 60_000 }); await row.click();
    await one(page.getByTestId("follow-up-assistant-asks")).waitFor({ timeout: 60_000 });
    await one(page.getByRole("button", { name: ABOUT })).waitFor({ timeout: 30_000 }); await page.waitForTimeout(1500);
  };
  const sizes = [["panel", wide], ["phone", PHONE]];
  for (const [at, vp] of sizes) for (const theme of ["light", "dark"]) {
    await shoot(`assistant-${at}`, vp, theme, async page => { await show(page, vp); await settle(page, `assistant-${at}`); });
    await shoot(`assistant-${at}-open`, vp, theme, async page => { await show(page, vp); await open(page, ABOUT, "Which channel will you read?"); await settle(page, `assistant-${at}-open`); });
  }
  let sent = false;
  for (const [at, vp] of sizes) for (const theme of ["light", "dark"]) await shoot(`assistant-${at}-replied`, vp, theme, async page => {
    await show(page, vp);
    // Sent once through the form; every later page draws the mark the worker keeps.
    if (!sent) { sent = true; await open(page, ABOUT, "Which channel will you read?"); await one(page.getByRole("button", { name: "Send reply" })).click(); await field(page).waitFor({ state: "detached", timeout: 15_000 }).catch(() => failures.push("reply-everywhere: the Assistant's reply didn't send")); }
    await one(page.getByText(/^You replied · /)).waitFor({ timeout: 15_000 }).catch(() => failures.push(`reply-everywhere: no mark on the Assistant's row (${at}, ${theme})`)); await page.waitForTimeout(4500); await settle(page, `assistant-${at}-replied`);
  });
}
