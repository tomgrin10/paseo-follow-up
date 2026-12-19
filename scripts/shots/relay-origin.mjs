// --only relay-origin: a question the Assistant relayed, in Your questions' history, with where it was asked
// (invariant 1061, a-relay-carries-its-id-and-how-to-answer). Review only.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["relay-origin"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call, seeded, home, cli }) => relayOriginShots({ shoot, call, seeded, home, cli }),
};

/**
 * Two answered questions in billing's history: one the developer asked on Telegram, one they typed to the Assistant in
 * Paseo (`via: "assistant"`, `origin` Telegram or none), each row reading "asked on Telegram" or "through the
 * Assistant". A relay is only made by the Assistant, so the two are asked and answered through the usual RPCs, then
 * their `via` and `origin` are set in the isolated harness's context.json and the worker is reloaded to read them.
 * Desktop 1440 light and phone 390x844 dark. Fictional data only.
 */
async function relayOriginShots({ shoot, call, seeded, home, cli }) {
  const { DESKTOP, PHONE, WORKSPACES, openHome } = kit;
  const billing = seeded.workspaces.find(w => w.key === "billing");
  const spec = WORKSPACES.find(w => w.key === "billing");
  const ROWS = [
    ["Is the invoice export ready for the release?", "Not yet: the CSV totals check still fails on one fixture. One fix left.", { channel: "telegram" }],
    ["Why did the nightly retry run take twice as long?", "The gateway rate-limited us for 20 minutes; the retries waited it out. Nothing to change.", null],
  ];
  const ids = [];
  for (const [ask, reply] of ROWS) {
    const r = (await call("follow.context-ask", { workspaceId: billing.workspaceId, ask, via: "field" })).request;
    await call("follow.context-reply", { agentId: r.askedOf, requestId: r.id, text: reply });
    await call("follow.question-action", { id: r.id, action: "done" });
    ids.push(r.id);
  }
  const file = join(home, "plugin-data", "follow-up", "context.json");
  const saved = async () => { const f = JSON.parse(await fs.readFile(file, "utf8").catch(() => "{\"requests\":[]}")); return ids.every(id => f.requests?.some(r => r.id === id && r.done)) ? f : null; };
  let f = null;
  for (let i = 0; !(f = await saved()); i++) { if (i > 120) throw new Error("relay-origin: context.json never saved the questions"); await new Promise(r => setTimeout(r, 250)); }
  f.requests = f.requests.map(r => { const at = ids.indexOf(r.id); return at < 0 ? r : { ...r, via: "assistant", origin: ROWS[at][2] }; });
  await fs.writeFile(file, JSON.stringify(f));
  await cli("plugin", "reload", "follow-up");
  for (let i = 0; ; i++) {
    const list = await call("follow.context-list", { workspaceId: billing.workspaceId }).catch(() => null);
    if (list?.requests?.filter(r => ids.includes(r.id) && r.via === "assistant").length === 2) break;
    if (i > 240) throw new Error("relay-origin: the worker didn't come back with the relayed questions");
    await new Promise(r => setTimeout(r, 250));
  }
  const visible = l => l.filter({ visible: true }).first();
  const card = page => visible(page.locator("[data-your-questions]"));
  const TALL = { width: DESKTOP.width, height: 1100 };
  const open = async (page, vp) => {
    await openHome(page); if (vp === PHONE) await page.setViewportSize(PHONE);
    for (let i = 0; ; i++) { try { await openHomeRow(page, spec.title); break; } catch (error) { if (i >= 2) throw error; await page.keyboard.press("Escape"); } }
    await visible(card(page)).waitFor({ timeout: 60_000 });
    const row = visible(page.getByRole("button", { name: /^History, \d+ questions?/ }));
    await row.click();
    const line = visible(page.getByText(/· asked on Telegram$/));
    await line.waitFor({ timeout: 30_000 });
    await visible(page.getByText(/· through the Assistant$/)).waitFor();
    await line.evaluate(el => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(400);
    const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (o > 1) throw new Error(`relay-origin scrolls sideways (${o}px)`);
  };
  await shoot("relay-origin-history-desktop-light", TALL, "light", page => open(page, TALL));
  await shoot("relay-origin-history-phone-dark", PHONE, "dark", page => open(page, PHONE));
}
