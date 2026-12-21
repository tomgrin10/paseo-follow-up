// --only archive-instant (invariant 1139, an-archive-hides-the-row-at-once): click -> the row leaves Home, for both ways
// to archive a workspace. Follow-up's row menu (Archive workspace… then the confirm), with Paseo answering at its own
// speed and with its answer held SLOW_MS (Paseo's checks and a worktree teardown take that long on a real workspace),
// and refused (the row comes back). Paseo's own one-click Archive in its sidebar, with Home open beside it, and its Undo
// (the row comes back). Each case is timed from the click until the row's node is gone from Home, in page time (rAF),
// and a second shot is taken SNAP_MS after the click: what the developer sees then. Writes archive-instant.json.
// Every workspace is fictional; each case archives its own, so the run never reuses one.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { homeRow } from "../ui-home.mjs";

let kit;
const SLOW_MS = 2500, SNAP_MS = 300, WAIT_MS = 20_000;
const rpc = (name, input) => ({ rpc: name, input });
const CASES = {
  fuReal: "Lantern glow tweaks", fuSlow: "Orchard path lights", fuSlowSnap: "Meadow gate hinges", fuRefused: "Harbor bell timer",
  paseoTimed: "Quarry stair rails", paseoSlow: "Pebble path signs", paseoSnap: "Willow fence posts", paseoUndo: "Comet tail colors",
};

export default {
  names: ["archive-instant"],
  review: true,
  paseo: 21,
  init: k => { kit = k; },
  states: () => Object.entries(CASES).map(([key, title], i) => ({ key: `ai-${key}`, title, minute: 300 + i, prompt: `acme: ${title.toLowerCase()}.`,
    steps: [rpc("follow.enroll", { goal: title }), { item: { type: "assistant_message", text: `${title}: done for today.` } }] })),
  run: ({ shoot, out }) => shots({ shoot, out }),
};

async function shots({ shoot, out }) {
  const { DESKTOP, log, openHome } = kit;
  const results = [];
  const init = `try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch {}`;
  /** Holds Paseo's archive request `delay` ms, or answers it with `refuse` (Paseo's refusal shape) after `delay`. */
  const proxy = ({ delay = 0, refuse = null }) => ws => {
    const server = ws.connectToServer();
    server.onMessage(m => ws.send(m));
    ws.onMessage(m => {
      if (typeof m !== "string" || !m.includes("archive_workspace_request")) { server.send(m); return; }
      setTimeout(() => {
        if (!refuse) { server.send(m); return; }
        const r = JSON.parse(m).message;
        ws.send(JSON.stringify({ type: "session", message: { type: "archive_workspace_response", payload: { requestId: r.requestId, workspaceId: r.workspaceId, archivedAt: null, error: refuse } } }));
      }, delay);
    });
  };
  /** From the next click: when no visible node carries the row's label (`gone`), or one does again (`back`). */
  const arm = (page, label, want) => page.evaluate(([label, want]) => {
    const shown = () => [...document.querySelectorAll("[aria-label]")].some(e => e.getAttribute("aria-label") === label && e.checkVisibility());
    const w = window.__ai = { t0: null, ms: null };
    document.addEventListener("click", () => { w.t0 ??= performance.now(); }, { capture: true, once: true });
    const look = () => { if (w.t0 != null && (want === "gone" ? !shown() : shown())) { w.ms = performance.now() - w.t0; return; } requestAnimationFrame(look); };
    requestAnimationFrame(look);
  }, [label, want]);
  const read = async (page, ms = WAIT_MS) => { await page.waitForFunction(() => window.__ai?.ms != null, null, { timeout: ms }).catch(() => undefined); return page.evaluate(() => window.__ai?.ms ?? null); };
  const record = (what, ms) => { const r = { case: what, ms: ms == null ? null : Math.round(ms) }; results.push(r); log(`archive-instant ${what}: ${r.ms == null ? "not within the wait" : `${r.ms} ms`}`); };
  // A tall window, and every fold opened ("N more"): each case's row is on screen beside the others.
  const TALL = { width: DESKTOP.width, height: 1500 };
  const unfold = async page => { for (let i = 0; i < 4; i++) { const more = page.getByRole("button", { name: /^\d+ more$/ }).filter({ visible: true }).first(); if (!await more.count()) break; await more.click(); await page.waitForTimeout(300); } };
  const labelOf = async (page, title) => { await unfold(page); const row = await homeRow(page, title, { timeout: 60_000 }); await row.scrollIntoViewIfNeeded(); return { row, label: await row.getAttribute("aria-label") }; };
  // The pointer off Paseo's sidebar before a shot: its hover card names the harness's temp folder.
  const away = page => page.mouse.move(650, 40);
  const home = async page => { await openHome(page); await page.setViewportSize(TALL); await page.waitForTimeout(300); };
  /** Once Paseo has answered (its toast, or `ms`), whether the row is still gone: nothing flickers back. */
  const staysGone = async (page, label, toast, ms = 0) => {
    if (toast) await page.getByText(toast).filter({ visible: true }).first().waitFor({ timeout: 30_000 }).catch(() => undefined);
    if (ms) await page.waitForTimeout(ms);
    await page.waitForTimeout(1500);
    return page.evaluate(l => ![...document.querySelectorAll("[aria-label]")].some(e => e.getAttribute("aria-label") === l && e.checkVisibility()), label);
  };

  /** Follow-up's row menu: right-click, Archive workspace…, then the confirm's Archive workspace (the timed click). */
  const fuArchive = async (page, title, want, wait) => {
    await home(page);
    const { row, label } = await labelOf(page, title);
    await row.click({ button: "right", position: { x: 160, y: 18 } });
    await page.getByRole("menuitem", { name: "Archive workspace…" }).filter({ visible: true }).first().click();
    const confirm = page.getByRole("button", { name: "Archive workspace", exact: true }).filter({ visible: true }).first();
    await confirm.waitFor();
    await arm(page, label, want);
    await confirm.click();
    await away(page);
    if (wait === "snap") { await page.waitForTimeout(SNAP_MS); return null; }
    const ms = await read(page);
    if (want === "gone" && ms != null) log(`archive-instant ${title}: still gone once Paseo answered: ${await staysGone(page, label, `Archived ${title}`)}`);
    return ms;
  };
  /** Paseo's own Archive: the one-click button on its sidebar row (hover shows it), with Home open beside it. */
  const paseoArchive = async (page, title, wait) => {
    await home(page);
    const { label } = await labelOf(page, title);
    const side = page.locator('[data-testid^="sidebar-workspace-row-"]').filter({ hasText: title }).filter({ visible: true }).first();
    await side.waitFor({ timeout: 30_000 }); await side.scrollIntoViewIfNeeded(); await side.hover(); await page.waitForTimeout(300);
    const button = side.locator('[data-testid^="sidebar-workspace-archive-button-"]').first();
    await arm(page, label, "gone");
    await button.click();
    // A workspace Paseo would lose work in asks first: confirm, still inside the timed window.
    const ask = page.getByRole("alertdialog").getByRole("button", { name: /^Archive/ });
    if (await ask.waitFor({ timeout: 400 }).then(() => true, () => false)) await ask.click();
    await away(page);
    if (wait === "snap") { await page.waitForTimeout(SNAP_MS); return { label, ms: null }; }
    const ms = await read(page);
    if (ms != null && wait === "settle") log(`archive-instant ${title}: still gone once Paseo answered: ${await staysGone(page, label, null, SLOW_MS)}`);
    return { label, ms };
  };

  const o = (ws, extra = {}) => ({ noWide: true, scale: 1, init, ...(ws ? { ws } : {}), ...extra });
  // Follow-up's Archive at Paseo's own speed (a directory workspace: no teardown).
  await shoot("ai-fu-real", TALL, "light", async page => record("Follow-up Archive, Paseo's own speed", await fuArchive(page, CASES.fuReal, "gone")), o(null));
  // ... and with Paseo's answer held SLOW_MS, as a worktree's checks and teardown take.
  await shoot("ai-fu-slow", TALL, "light", async page => record(`Follow-up Archive, Paseo answers after ${SLOW_MS} ms`, await fuArchive(page, CASES.fuSlow, "gone")), o(proxy({ delay: SLOW_MS })));
  await shoot("ai-fu-slow-snap", TALL, "light", async page => { await fuArchive(page, CASES.fuSlowSnap, "gone", "snap"); }, o(proxy({ delay: SLOW_MS })));
  // Refused: the row leaves, then comes back with the failure toast.
  await shoot("ai-fu-refused", TALL, "light", async page => {
    await fuArchive(page, CASES.fuRefused, "gone", "snap");
    const { label } = await labelOf(page, CASES.fuRefused).catch(() => ({ label: null }));
    await page.getByText(/Couldn't archive Harbor bell timer/).filter({ visible: true }).first().waitFor({ timeout: 15_000 });
    record("Follow-up Archive refused: row back", label ? 0 : null);
  }, o(proxy({ delay: 1500, refuse: "Worktree teardown failed: example teardown exited 1" })));
  // Paseo's own Archive, from its sidebar.
  await shoot("ai-paseo", TALL, "light", async page => record("Paseo's sidebar Archive", (await paseoArchive(page, CASES.paseoTimed)).ms), o(null));
  // ... and with Paseo's answer held SLOW_MS (Paseo's app hides its own row on the click either way).
  await shoot("ai-paseo-slow", TALL, "light", async page => record(`Paseo's sidebar Archive, Paseo answers after ${SLOW_MS} ms`, (await paseoArchive(page, CASES.paseoSlow, "settle")).ms), o(proxy({ delay: SLOW_MS })));
  await shoot("ai-paseo-snap", TALL, "light", async page => { await paseoArchive(page, CASES.paseoSnap, "snap"); }, o(proxy({ delay: SLOW_MS })));
  // ... and its Undo: the row comes back on Home.
  await shoot("ai-paseo-undo", TALL, "light", async page => {
    const { label } = await paseoArchive(page, CASES.paseoUndo);
    // Paseo's toast: "Undo" beside its shortcut, so matched by its words.
    const undo = page.getByText("Undo", { exact: true }).filter({ visible: true }).last();
    await undo.waitFor({ timeout: 10_000 });
    await arm(page, label, "back");
    await undo.click();
    record("Paseo's Undo after a finished archive: row back", await read(page, 90_000));
  }, o(null));
  await fs.writeFile(join(out, "archive-instant.json"), JSON.stringify(results, null, 2));
}
