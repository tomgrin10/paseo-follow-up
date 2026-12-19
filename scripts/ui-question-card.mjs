// The chat's question card, as screenshot scenes drive it (one place, so a card redesign is one change here).
// A brief with one decision that is an open question draws the question block (client/brief.tsx `asked`, invariant
// 206 one-question-block, e5e3cc04a): lettered radios ("A. UTF-8, recommended…"), a pick opens its note field
// ("Note for the agent, sent with A on Q1, optional"), and Send ("Send your Q1 answer to the agent") sends it.
// There is no one-tap "Answer A: …" button and no "Add note" link on that card any more.
// A card with several decisions is the brief's own select form (radios "A: UTF-8 (recommended)", "Add note to decision N").

const visible = l => l.filter({ visible: true }).first();
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The question block's option radio for `letter` (A-E), optionally checked against its label. */
export const cardOption = (page, letter, label) =>
  visible(page.getByRole("radio", { name: new RegExp(`^${letter}\\. ${label ? escape(label) : ""}`) }));

/** The question block's Send. */
export const cardSend = page => visible(page.getByRole("button", { name: /^Send your Q\d+ answer to the agent$/ }));

/** The note field a pick opened ("Note for the agent, sent with A on Q1, optional"). */
export const cardNote = page => visible(page.getByLabel(/^Note for the agent, sent with [A-E] on Q\d+, optional$/));

/** Waits for the card to be on screen with its options. */
export async function waitCard(page, { timeout = 30_000 } = {}) { await cardOption(page, "A").waitFor({ timeout }); }

/** Picks `letter`, then presses Send: the card's one answer path. */
export async function answerCard(page, letter, { note } = {}) {
  await cardOption(page, letter).click();
  if (note) await cardNote(page).fill(note);
  await cardSend(page).click();
}

/** Picks `letter` and types a note into the field the pick opened; returns the field. */
export async function noteCard(page, letter, note) {
  await cardOption(page, letter).click();
  const field = cardNote(page);
  await field.fill(note);
  return field;
}

/**
 * A question's row by its stable reference, as rows speak it (invariant 274, shared/question-title.ts questionSpoken):
 * "<title>, Q1. <status>. Open". Never by its title, which the agent words (AGENTS.md); never `/^Q1,/`, which broke when
 * the number moved after the title (ccb2bd6d8).
 */
export const questionRowName = id => new RegExp(`, ${id}(?=[,.]|$)`);
export const questionRow = (page, id) => visible(page.getByRole("button", { name: questionRowName(id) }));

/** A Needs-you item's Answer button for question `id` ("Answer <title>, Q1"; needsYou.needsYou.answer2). */
export const answerButton = (page, id) => visible(page.getByRole("button", { name: new RegExp(`^Answer .*${questionRowName(id).source}`) }));

/**
 * Shows question `id` until `probe` (a locator inside its card) is visible. The workspace view draws an open question
 * expanded in Needs you, and its row toggles it, so a row is pressed only while the card is not showing: pressing
 * the first `, Q1` row blindly collapsed an open card (2026-12-17).
 */
export async function openQuestion(page, id, probe, { timeout = 30_000 } = {}) {
  const shown = () => visible(probe).isVisible().catch(() => false);
  const until = Date.now() + timeout;
  await visible(probe).waitFor({ timeout: 3000 }).catch(() => undefined);
  const rows = page.getByRole("button", { name: questionRowName(id) }).filter({ visible: true });
  for (let i = 0; !(await shown()) && Date.now() < until; i++) {
    const n = await rows.count();
    if (!n) { await page.waitForTimeout(500); continue; }
    await rows.nth(i % n).click();
    await visible(probe).waitFor({ timeout: 2500 }).catch(() => undefined);
  }
  await visible(probe).waitFor({ timeout: Math.max(1000, until - Date.now()) });
}
