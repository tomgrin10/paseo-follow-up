// --only deploy-check-fails (a-deploy-check-that-cant-work-says-so, docs/prs.md#deployments): a deploy check whose roles
// have no service, four hours on. Its one row at the head of Needs you (desktop, sidebar, phone), Open Settings pressed,
// and the task that waits for that deploy. Every name is invented. The parts to look at go to deploy-check-fails.json.
import * as fs from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const DEPLOY = { gcpProject: "acme-prod", serviceLabel: "app=shop", servicePrefix: "acme-shop-", roles: ["api", "site", "jobs"], registry: "us-central1-docker.pkg.dev", imagePath: "acme-prod/shop-images", images: ["shop-api", "shop-site"] };
const TITLE = "Nightly ledger export", PROMPT = "Export the ledger every night.", TASK = "Check the first nightly export";
const ROW = "The deploy check isn't working", WHY = "no Cloud Run service for site, jobs";

export default {
  names: ["deploy-check-fails"],
  review: true,
  paseo: 16,
  init: k => { kit = k; },
  pulls: () => ({ 9601: { title: "Write the ledger export every night", state: "MERGED", author: "dana", merge: "9601".padStart(40, "a"), checks: [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }] } }),
  states: () => [{ key: "dc-export", title: TITLE, minute: 194, prompt: PROMPT, flag: false, steps: [rpc("follow.enroll", { goal: "Nightly ledger export" }), rpc("follow.register-pr", { repo: "example/app", number: 9601, stack: "Ledger export" }),
    rpc("follow.obligation", { title: TASK, status: "waiting", evidence: "", afterPrs: ["example/app#9601"] }), msg("Merged. I'll check the first export once it deploys.")] }],
  env: production,
  run: ctx => shots(ctx),
};

/** A fake Cloud Run where only the api role runs. */
async function production({ bin }) {
  await fs.writeFile(join(bin, "gcloud"), "#!/bin/sh\necho fake-token\n"); await fs.chmod(join(bin, "gcloud"), 0o700);
  const server = createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ items: [{ metadata: { name: "acme-shop-api-x", labels: {} } }] })); });
  await new Promise(done => server.listen(0, "127.0.0.1", done)); server.unref();
  return { FOLLOW_UP_CLOUD_RUN_API: `http://127.0.0.1:${server.address().port}` };
}

async function shots({ shoot: shootAny, call, seeded, home }) {
  const { DESKTOP, ORIGIN, PHONE, SIDEBAR, failures, openHome, out, until } = kit;
  const { openHomeRow } = await import("../ui-home.mjs");
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { noWide: true, init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const ws = seeded.workspaces.find(w => w.key === "dc-export");
  await call("follow.set-pr-workflow", { repo: "example/app", deploy: DEPLOY });
  const file = join(home, "plugin-data", "follow-up", "deploy-check.json");
  await until("the check to fail", async () => {
    await call("follow.refresh", { workspaceId: ws.workspaceId }).catch(() => {});
    return !!JSON.parse(await fs.readFile(file, "utf8").catch(() => "{}")).repos?.["example/app"];
  }, { tries: 240, every: 500 });
  // Four hours of it: only the start is moved back, the rest is what the worker wrote.
  const kept = JSON.parse(await fs.readFile(file, "utf8")); const r = kept.repos["example/app"];
  r.since = new Date(Date.parse(r.since) - 4 * 3_600_000).toISOString(); await fs.writeFile(file, JSON.stringify(kept));
  const frames = {};
  const see = l => l.filter({ visible: true }).first();
  const mark = async (page, name, parts) => { frames[name] = []; for (const p of parts) { const b = await p.boundingBox(); if (!b) failures.push(`deploy-check-fails: ${name} doesn't draw ${p}`); else frames[name].push([b.x - 4, b.y - 4, b.width + 8, b.height + 8].map(Math.round)); }
    if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) failures.push(`deploy-check-fails: ${name} scrolls sideways`); };
  for (const [view, size] of [["home-1440", DESKTOP], ["sidebar", SIDEBAR], ["phone-390", PHONE]]) for (const theme of ["light", "dark"]) await shoot(`deploy-check-fails-${view}-${theme}`, size, theme, async page => {
    if (view === "sidebar") { await page.goto(`${ORIGIN}/settings/sidebar`); await page.getByText("Default view", { exact: true }).first().click(); await page.getByText("Follow-up: Needs you", { exact: true }).last().click(); }
    await openHome(page); await page.setViewportSize(size);
    const root = view === "sidebar" ? page.getByTestId("plugin-sidebar-view") : page;
    const button = see(root.getByRole("button", { name: "Open Settings", exact: true }));
    await see(root.getByText(ROW, { exact: true })).waitFor({ timeout: 60_000 }); await page.waitForTimeout(500);
    await mark(page, `${view}-${theme}`, [see(root.getByText(ROW, { exact: true })), see(root.getByText(new RegExp(WHY))), button]);
    if (view !== "sidebar") return;
    // The same row in Home's own list, narrow beside the sidebar view: the title whole, the button under the text.
    const last = l => l.filter({ visible: true }).last(), title = last(page.getByText(ROW, { exact: true })), under = last(page.getByRole("button", { name: "Open Settings", exact: true }));
    await mark(page, `narrow-home-${theme}`, [title, last(page.getByText(new RegExp(WHY))), under]);
    const [t, b] = [await title.boundingBox(), await under.boundingBox()];
    if (!t || !b || t.x < 330 || b.y < t.y + t.height || await title.evaluate(e => e.scrollWidth > e.clientWidth)) failures.push("deploy-check-fails: the narrow Home cuts the title or keeps the button beside it");
  });
  await shoot("deploy-check-fails-settings-1440-light", DESKTOP, "light", async page => {
    await openHome(page); await page.setViewportSize(DESKTOP);
    await see(page.getByRole("button", { name: "Open Settings", exact: true })).click();
    const line = see(page.getByText(new RegExp(`isn't working: ${WHY}`))); await line.waitFor({ timeout: 30_000 }); await page.waitForTimeout(2000);
    const at = await line.boundingBox(); if (!at || at.y < 0 || at.y > DESKTOP.height - 40) failures.push(`deploy-check-fails: Open Settings leaves the repository's line off screen (${at?.y})`);
    await mark(page, "settings-1440-light", [line]);
  });
  await shoot("deploy-check-fails-task-1440-light", DESKTOP, "light", async page => {
    await openHome(page); await page.setViewportSize(DESKTOP); await openHomeRow(page, TITLE);
    const line = see(page.getByText(new RegExp(`deploy check isn't working: ${WHY}`, "i"))); await line.waitFor({ timeout: 30_000 }); await line.scrollIntoViewIfNeeded(); await page.waitForTimeout(500);
    await mark(page, "task-1440-light", [line]);
  });
  await fs.writeFile(join(out, "deploy-check-fails.json"), JSON.stringify(frames, null, 2));
}
