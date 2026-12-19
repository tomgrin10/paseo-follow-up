// --only catch-up-sent (invariant catch-up-says-what-it-sent, docs/needs-you.md#catch-up): a note sent from Catch up's
// note box, then the card's footer and the More context panel. Phone and desktop (with --wide, 2560 too),
// light and dark. The same drive runs on a checkout without the mark, for the before render.
import { openCatchUp } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["catch-up-sent"],
  review: true,
  traits: ["needs-you-states", "pick-notes-states"],
  init: k => { kit = k; },
  run: ({ shoot, call }) => sentShots({ shoot, call }),
};

const NOTE = "Hold the merge until the staging check is green.";

async function sentShots({ shoot, call }) {
  const { DESKTOP, PHONE, openHome } = kit;
  // The merge card (a card that isn't a question, so it has the note box), found by its header, never the rail's labels.
  const toMerge = (page, size) => toCard(page, size, /Search filters/);
  const toCard = async (page, size, heading) => {
    await openHome(page); if (size === PHONE) await page.setViewportSize(PHONE);
    await openCatchUp(page);
    const here = () => page.getByRole("heading", { name: heading }).filter({ visible: true }).first();
    for (let i = 0; !(await here().isVisible()); i++) {
      if (i > 30) throw new Error("catch-up-sent: no merge card");
      await page.getByRole("button", { name: /^Skip this (?!workspace)/ }).filter({ visible: true }).first().click();
      await page.waitForTimeout(250);
    }
    await page.waitForTimeout(800);
  };
  const sendNote = async page => {
    const field = page.getByLabel("Tell the agent something").filter({ visible: true }).first();
    await field.click(); await field.fill(NOTE);
    await page.getByRole("button", { name: "Send to the agent" }).filter({ visible: true }).first().click();
    await page.waitForTimeout(2500);
    await page.locator("body").click({ position: { x: 2, y: 2 } }).catch(() => undefined); // blur, so the phone's bar comes back
    await page.waitForTimeout(600);
  };
  const more = async page => {
    await page.getByRole("button", { name: /^More context$/ }).filter({ visible: true }).first().click();
    await page.getByText("I don't get it").filter({ visible: true }).first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
  };
  // The other two states, for real: an idle agent's card takes the note (Sent · hh:mm); a busy agent's card keeps it
  // queued, and Cancel on the queued message (Needs you's own Cancel, follow.queue-action) settles it Failed.
  // Waits for the mark, saying where the note stands in the queue each 5 s (a harness agent may never take a send).
  const markState = async (page, state) => {
    for (let i = 0; i < 12; i++) {
      if (await page.locator(`[data-catch-up-sent="${state}"]`).filter({ visible: true }).first().isVisible()) return;
      const q = await call("follow.queue-list", {}).catch(e => ({ items: [], recent: [], error: String(e) }));
      console.log(`[cus] waiting for ${state}: ${[...q.items, ...q.recent].filter(x => /note-/.test(x.id)).map(x => `${x.id.slice(-13)}=${x.state}${x.reason ? `(${x.reason})` : ""}`).join(", ") || q.error || "no note in the queue"}`);
      await page.waitForTimeout(5000);
    }
    throw new Error(`catch-up-sent: the mark never read ${state}`);
  };
  const sentMark = page => page.locator("[data-catch-up-sent]").filter({ visible: true }).first();
  // Sent: a More context ask the card's agent answered (context_reply), the round trip scripts/shots/catch-up.mjs drives:
  // the fixture provider never confirms a plain send here, and an answered ask reached its agent for real.
  const ASKED = "When a CSV row matches an existing contact";
  // The shot's size comes in: openHome sizes the window to its default, so the page can't tell a phone shot yet.
  const reachSent = async (page, size) => {
    await openHome(page); if (size === PHONE) await page.setViewportSize(PHONE);
    await openCatchUp(page);
    const card = () => page.locator("[data-catch-up-card]").getByText(ASKED).filter({ visible: true }).first();
    for (let i = 0; !(await card().isVisible()); i++) {
      if (i > 30) throw new Error("catch-up-sent: no question card");
      await page.getByRole("button", { name: /^Skip this (?!workspace)/ }).filter({ visible: true }).first().click();
      await page.waitForTimeout(250);
    }
    await page.getByRole("button", { name: /^More context$/ }).filter({ visible: true }).first().click();
    await page.getByRole("button", { name: /^Ask (?!the Assistant)/ }).filter({ visible: true }).first().click();
    await page.getByText(/^1 getting context$/).filter({ visible: true }).first().waitFor();
    const asked = (await call("follow.context-list", {})).requests.filter(r => r.state === "asking").at(-1);
    if (!asked) throw new Error("catch-up-sent: the ask wasn't recorded");
    await call("follow.context-reply", { agentId: asked.askedOf, requestId: asked.id, text: "Rows match on email, ignoring case. Update overwrites the name and phone; skip keeps the old values." });
    await page.getByText(/^1 getting context$/).filter({ visible: true }).first().waitFor({ state: "hidden", timeout: 30000 });
    await page.getByRole("button", { name: /^Skip this (?!workspace)/ }).filter({ visible: true }).first().click();
    await card().waitFor({ timeout: 30000 });
    await markState(page, "sent"); await page.waitForTimeout(600);
  };
  const reachFailed = async (page, size) => {
    await toMerge(page, size); await sendNote(page);
    const { items } = await call("follow.queue-list", {});
    // The newest note: the one just sent from the card on screen.
    const note = items.filter(i => /:note-[0-9a-f]{8}$/.test(i.id)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
    if (!note) throw new Error(`catch-up-sent: no queued note to cancel (${items.map(i => `${i.id}=${i.state}`).join(", ")})`);
    console.log(`[cus] cancelling ${note.id.slice(-13)} (${note.state})`);
    await call("follow.queue-action", { itemId: note.id, action: "cancel" });
    await markState(page, "failed"); await page.waitForTimeout(400);
  };
  for (const [state, reach] of [["sent", reachSent], ["failed", reachFailed]]) for (const [tag, size, theme] of [["desktop", DESKTOP, "light"], ["phone", PHONE, "dark"]]) {
    await shoot(`cus-${state}-footer-${tag}-${theme}`, size, theme, async page => { await reach(page, size); await sentMark(page).scrollIntoViewIfNeeded(); }, { noWide: true });
    await shoot(`cus-${state}-panel-${tag}-${theme}`, size, theme, async page => { await reach(page, size); await more(page); }, { noWide: true });
  }
  if (process.env.CUS_ONLY_STATES) return;
  for (const theme of ["light", "dark"]) {
    for (const [tag, size] of [["phone", PHONE], ["desktop", DESKTOP]]) {
      await shoot(`cus-footer-${tag}-${theme}`, size, theme, async page => { await toMerge(page, size); await sendNote(page); });
      await shoot(`cus-panel-${tag}-${theme}`, size, theme, async page => { await toMerge(page, size); await sendNote(page); await more(page); });
    }
  }
}
