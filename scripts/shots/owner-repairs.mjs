// --only owner-repairs (a-repair-goes-to-the-prs-agent, invariant 1225): a second agent opened #4821 for its task, its
// checks fail after Auto-send turned on, and the real engine sends the repair to that agent, never to the main agent.
// The Messages to the agent card while it waits (its row's sheet too) and once sent, at 1440 and 390, light and dark. All data fictional.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";
let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const check = (name, conclusion) => ({ name, status: "COMPLETED", conclusion });
const TITLE = "Checkout rework", HELPER = "Payment step", N = 4821;
const PROMPT = "Rework the checkout: plan it and hand out the steps.";

export default {
  names: ["owner-repairs"],
  review: true,
  init: k => { kit = k; },
  pulls: () => ({ [N]: { title: "Validate cards before paying", state: "OPEN", author: "dana", checks: [check("lint", "SUCCESS"), check("test", "SUCCESS")], files: ["src/pay/card.ts"] } }),
  states: () => [{ key: "owner-repairs", title: TITLE, minute: 197, prompt: PROMPT, flag: false,
    helpers: [{ title: HELPER, prompt: "Own the payment step of the checkout rework.", steps: [rpc("follow.register-pr", { repo: "example/app", number: N, stack: "Payment step" }), msg("The payment step's PR is open.")] }],
    steps: [rpc("follow.enroll", { goal: "Checkout rework" }), msg("The payment step is with its agent.")] }],
  run: ctx => shots(ctx),
};

async function shots({ shoot, call, seeded, home }) {
  const { BASE, VIEW, DESKTOP, PHONE, clockFile, log, openHome, setDaemonClock, until } = kit;
  const w = seeded.workspaces.find(x => x.key === "owner-repairs"), helper = w.helpers[0];
  const read = async () => (await call("follow.get", { workspaceId: w.workspaceId })).workspace;
  const refresh = () => call("follow.refresh", { workspaceId: w.workspaceId });
  const step = async ms => { const c = JSON.parse(await fs.readFile(clockFile, "utf8")); await setDaemonClock(Math.round(c.fake + (Date.now() - c.real) * c.rate) + ms); };
  const scripts = JSON.parse(await fs.readFile(join(home, "fixture-scripts.json"), "utf8"));
  scripts[`agent:${helper.agentId}`] = [msg("Looking at the failed test."), { hold: true }];
  await fs.writeFile(join(home, "fixture-scripts.json"), JSON.stringify(scripts));
  await setDaemonClock(BASE + VIEW - 6 * 60_000);
  await call("follow.obligation", { agentId: w.agentId, title: "Build the payment step", status: "waiting", workingAgentId: helper.agentId, evidence: "With its agent" });
  await call("follow.control", { workspaceId: w.workspaceId, enable_auto_sends: true });
  // What fails when Auto-send turns on is the backlog, the developer's to send: the failure comes after that read.
  await until("the baseline read", async () => { await refresh(); return Array.isArray((await read()).autoSendsBaseline?.keys); }, { tries: 240, every: 500 });
  const file = join(home, "gh-fixture.json"), d = JSON.parse(await fs.readFile(file, "utf8"));
  d[N] = { ...d[N], checks: [check("lint", "SUCCESS"), check("test", "FAILURE")] };
  await fs.writeFile(file, JSON.stringify(d));
  const state = async () => { await refresh(); const r = await read(); return { theirs: r.ownerRepairs?.[0]?.state ?? null, main: r.batches.filter(b => b.tasks.some(t => t.kind === "checks")).length }; };
  let last = null;
  await until(() => `the repair waits for its agent (${JSON.stringify(last)})`, async () => (last = await state()).theirs === "queued", { tries: 240, every: 500 });
  const TALL = { width: DESKTOP.width, height: 1040 };
  const views = async (name, words, then) => {
    for (const theme of ["light", "dark"]) for (const [vp, size] of [[TALL, "1440"], [PHONE, "390"]]) {
      await shoot(`or-${name}-${size}-${theme}`, vp, theme, async page => {
        // From Home's row: the detail pane at 1440, the full view on a phone (the chat would open the second agent's tab).
        await openHome(page); if (vp === PHONE) await page.setViewportSize(PHONE);
        await openHomeRow(page, TITLE);
        const fold = page.getByRole("button", { name: /^Messages to the agent/ }).filter({ visible: true }).last();
        await fold.waitFor({ timeout: 60_000 });
        if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click();
        const line = page.getByText(words).filter({ visible: true }).first();
        await line.waitFor({ timeout: 30_000 }); await fold.evaluate(el => el.scrollIntoView({ block: "start" })); await page.waitForTimeout(600);
        if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error("owner-repairs scrolls sideways");
        await then?.(page);
      });
    }
  };
  await views("queued", new RegExp(`Next message to ${HELPER}`));
  await views("switch", new RegExp(`Next message to ${HELPER}`), async page => {
    await page.getByRole("button", { name: /^Repair: / }).filter({ visible: true }).first().click();
    await page.getByText(new RegExp(`for ${HELPER}, goes when`)).filter({ visible: true }).first().waitFor({ timeout: 30_000 }); await page.waitForTimeout(500);
  });
  let n = 0;
  await until(() => `the repair goes to its agent (${JSON.stringify(last)})`, async () => { if (n++ % 10 === 0 && n < 80) await step(35_000); return (last = await state()).theirs === "sent"; }, { tries: 240, every: 500 });
  const got = async id => (await kit.client.fetchAgentTimeline(id, { projection: "canonical", limit: 100 })).entries.filter(e => e.item.type === "user_message" && /your PR needs work/.test(e.item.text ?? ""));
  await until("the message is in its chat", async () => (await got(helper.agentId)).length === 1, { tries: 120, every: 500 });
  if ((await got(w.agentId)).length || last.main) throw new Error("the main agent got the repair too");
  log(`owner-repairs: ${HELPER} got: ${(await got(helper.agentId))[0].item.text}`);
  await views("sent", new RegExp(`Sent to ${HELPER}`));
}
