// --only reask-draft: PR review shots (#1084). A pick and a note typed on a Needs-you question card, then the agent
// re-sends the same ask in a new turn (a second needs_you questions=["Q1"]). Local scene, not committed.
import * as fs from "node:fs/promises";
import { join } from "node:path";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const TITLE = "Search ranking";
const PROMPT = "WEB-52: rank search results by recent views as well as text match.";
const NEEDS = rpc("follow.needs-you", { kind: "decision", ask: "Pick how recent views weigh in", questions: ["Q1"] });
const AGAIN = "Carry on with the tests while Q1 is open.";
const NOTE = "Cap the boost at 2x so old pinned pages still show.";

export default {
  names: ["reask-draft"],
  review: true,
  init: k => { kit = k; },
  states: () => [{ key: "rd-rank", title: TITLE, minute: 160, prompt: PROMPT, flag: false,
    steps: [rpc("follow.enroll", { goal: "WEB-52 Search ranking" }),
      rpc("follow.ask-question", { title: "View weight", question: "How much should recent views count next to text match?", options: [{ letter: "A", label: "A small tiebreak only" }, { letter: "B", label: "A boost that decays over a week" }], recommend: "B" }),
      msg("Ranking reads view counts now; Q1 decides how much they count."),
      NEEDS] }],
  run: ctx => shots(ctx),
};

async function shots({ shoot, seeded, home, cli }) {
  const { DESKTOP, openChat, until, log } = kit;
  const ws = seeded.workspaces.find(w => w.key === "rd-rank");
  const TALL = { width: DESKTOP.width, height: 1000 };
  const visible = l => l.filter({ visible: true }).last();
  const scriptsFile = join(home, "fixture-scripts.json");
  const scripts = JSON.parse(await fs.readFile(scriptsFile, "utf8").catch(() => "{}"));
  scripts[AGAIN] = [msg("Tests pass for the text-match part. Q1 is still open."), NEEDS];
  await fs.writeFile(scriptsFile, JSON.stringify(scripts));
  const fill = async page => {
    await openChat(page, TITLE, PROMPT);
    const b = visible(page.getByRole("radio", { name: /^B\. A boost/ }));
    await b.waitFor({ timeout: 60_000 });
    await b.click();
    await visible(page.getByPlaceholder("Add a note (optional)")).fill(NOTE);
    await page.waitForTimeout(600);
  };
  const center = async page => { await visible(page.getByRole("radio", { name: /^B\. A boost/ })).evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(500); };
  await shoot("rd-1-typed-light", TALL, "light", async page => { await fill(page); await center(page); });
  await shoot("rd-2-reasked-light", TALL, "light", async page => {
    await fill(page);
    const f = join(home, "rd-again.txt");
    await fs.writeFile(f, AGAIN);
    await cli("send", ws.agentId, "--prompt-file", f, "--no-wait");
    await visible(page.getByText("Tests pass for the text-match part. Q1 is still open.")).waitFor({ timeout: 90_000 });
    await page.waitForTimeout(4000);
    log(`reask-draft: radios now ${await page.getByRole("radio", { name: /^B\. A boost/ }).count()}`);
    await center(page);
  });
}
