// --only task-movers (working-means-something-is-moving): the Agent's tasks card where each working task says what
// moves it: a PR whose checks run, an outside wait, and one nothing moves ("Stopped … · <agent> idle"). 1440 (the side
// panel beside the chat) and 390 (the larger view), light and dark. All data fictional.
let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const ok = name => ({ name, status: "COMPLETED", conclusion: "SUCCESS" });
const running = name => ({ name, status: "IN_PROGRESS", conclusion: null });
const TITLE = "Import retries";
const PROMPT = "ACME-815: retry failed imports and audit the exports.";
const PR = n => `example/app#${n}`;

export default {
  names: ["task-movers"],
  review: true,
  init: k => { kit = k; },
  pulls: () => ({
    4811: { title: "Retry failed imports with backoff", state: "OPEN", author: "dana", checks: [ok("lint"), running("test")], files: ["src/import/retry.ts"] },
  }),
  states: () => [{ key: "task-movers", title: TITLE, minute: 197, prompt: PROMPT, flag: false,
    steps: [rpc("follow.enroll", { goal: "ACME-815 Import retries" }),
      rpc("follow.register-pr", { repo: "example/app", number: 4811, stack: "Import retries" }),
      rpc("follow.obligation", { title: "Check retried imports reach the warehouse", status: "working", afterPrs: [PR(4811)], evidence: "PR open, tests running" }),
      rpc("follow.obligation", { title: "Backfill the export audit", status: "working", evidence: "Started the backfill script" }),
      rpc("follow.obligation", { title: "Use the parser's new error codes", status: "waiting", evidence: "Filed upstream", waitsFor: "https://github.com/acme/parser/issues/88" }),
      msg("The retry PR is open and its tests are running. The parser change waits on upstream.")] }],
  run: ({ shoot, call, seeded }) => shots({ shoot, call, seeded }),
};

async function shots({ shoot, call, seeded }) {
  const { DESKTOP, PHONE, openChat, until } = kit;
  const w = seeded.workspaces.find(x => x.key === "task-movers");
  await until(`${TITLE}: the PR read with its running check`, async () => {
    try { const r = await call("follow.get", { workspaceId: w.workspaceId }); return r.workspace.prs.some(p => p.snapshot?.checksRunning || p.snapshot?.checksPending); } catch { return false; }
  }, { tries: 600, every: 500 });
  const line = /^PR (example\/app)?#4811 · checks running$/;
  const TALL = { width: DESKTOP.width, height: 1100 };
  const fold = page => page.getByRole("button", { name: /^Agent's tasks, / }).filter({ visible: true }).last();
  const expand = async page => {
    await fold(page).waitFor({ timeout: 60_000 });
    if ((await fold(page).getAttribute("aria-expanded")) !== "true") await fold(page).click();
    await page.getByText(line).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    await page.getByText(/^Stopped /).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
  };
  const sideways = async page => { if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error("task-movers scrolls sideways"); };
  for (const theme of ["light", "dark"]) {
    await shoot(`movers-panel-1440-${theme}`, TALL, theme, async page => {
      await page.setViewportSize(TALL); await openChat(page, TITLE, PROMPT);
      await page.getByRole("button", { name: "Follow-up", exact: true }).last().click(); await expand(page);
      await fold(page).evaluate(el => el.scrollIntoView({ block: "start" })); await page.waitForTimeout(600);
    });
    await shoot(`movers-phone-390-${theme}`, PHONE, theme, async page => {
      await openChat(page, TITLE, PROMPT);
      await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
      await page.setViewportSize(PHONE); await expand(page);
      await fold(page).evaluate(el => el.scrollIntoView({ block: "start" })); await page.waitForTimeout(600); await sideways(page);
    });
  }
}
