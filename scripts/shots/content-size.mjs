// --only content-size (invariant 479, text-follows-paseo-sizes): an agent's question with a paragraph, inline code and
// a code block, in Home's pane at 1440 and on a 390x844 phone, light. Run it with `--content-size <px> --code-size <px>`
// to see the agent's words follow Content size and the code block follow Code size while Follow-up's own labels stay on
// Interface size. `--content-size-tag <tag>` names the shots (`content-size-<tag>-...`), for a before/after pair.
// All data fictional.
import { openHomeRow } from "../ui-home.mjs";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const TITLE = "Ledger export";
const PROMPT = "ACME-412: export the ledger as CSV for the finance team.";
const QUESTION = "Which delimiter should the export use?";
const BACKGROUND = [
  "The finance sheet opens CSV files with its own defaults, so the delimiter decides whether amounts land in one column.",
  "",
  "Today the job writes `amount` with a comma decimal for EU accounts:",
  "",
  "```",
  "npm run export:ledger -- --delimiter ';' --since 2026-03-01",
  "```",
].join("\n");

export default {
  names: ["content-size"],
  review: true,
  init: k => { kit = k; },
  states: () => [{ key: "content-size", title: TITLE, minute: 203, prompt: PROMPT,
    steps: [rpc("follow.enroll", { goal: "ACME-412 Ledger export" }),
      rpc("follow.ask-question", { title: QUESTION, question: QUESTION, background: BACKGROUND, links: [],
        options: [{ letter: "A", label: "Semicolon", consequence: "Safe for comma decimals" }, { letter: "B", label: "Comma", consequence: "The CSV default" }], recommend: "A" }),
      rpc("follow.needs-you", { kind: "decision", questions: ["Q1"], ask: "Pick the export delimiter" }),
      // The seed waits for the turn's last assistant message.
      { item: { type: "assistant_message", text: "Waiting on the delimiter before the export runs." } }] }],
  run: ({ shoot }) => shots({ shoot }),
};

async function shots({ shoot }) {
  const { PHONE, arg, openHome } = kit;
  const tag = arg("--content-size-tag", "after");
  const ready = async page => {
    // Park the pointer off the list (no hover preview), then unfold the background so its code block shows.
    await page.mouse.move(2, 2);
    const more = page.getByText("More", { exact: true }).filter({ visible: true }).first();
    await more.waitFor({ timeout: 60_000 }); await more.click(); await page.mouse.move(2, 2);
    const code = page.getByText("npm run export:ledger", { exact: false }).filter({ visible: true }).first();
    await code.waitFor({ timeout: 60_000 }); await code.scrollIntoViewIfNeeded(); await page.waitForTimeout(600);
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw new Error("content-size scrolls sideways");
  };
  await shoot(`content-size-${tag}-desktop-light`, { width: 1440, height: 1000 }, "light", async page => { await openHome(page); await openHomeRow(page, TITLE); await ready(page); });
  await shoot(`content-size-${tag}-phone-light`, PHONE, "light", async page => { await openHome(page); await page.setViewportSize(PHONE); await openHomeRow(page, TITLE); await ready(page); });
}
