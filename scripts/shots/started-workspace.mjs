// --only started-workspace (any-agent-starts-a-workspace): the card a chat shows after its agent started a workspace with
// start_workspace: the new workspace's name, branch and Open. The developer's request, the call as Paseo hands it over,
// and the agent's line. Desktop and phone, light and dark; writes started-workspace.json (the card's box per shot, for
// the red boxes). All data invented.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openTurnsFor } from "../ui-turns.mjs";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const CALLER = { key: "started-from", title: "Importer retries", prompt: "Make the importer retry a failed file twice before it gives up." };
const MADE = { key: "started-made", title: "Export page month" };
const WORDS = "the export page still says \"Totals for June\" after the 1st. Make it say the current month, and keep the heading's tone broad.";
const ASK = `Spin up a separate top-level workspace for this: ${WORDS}`;

export default {
  names: ["started-workspace"],
  review: true,
  paseo: 20,
  init: k => { kit = k; },
  states: () => [
    { ...MADE, project: "app", minute: 164, flag: false, prompt: WORDS, steps: [rpc("follow.enroll", { goal: WORDS }), msg("The heading reads its month from the export's own date now. I'm adding a test for the 1st.")] },
    { ...CALLER, project: "app", minute: 168, flag: false, steps: [rpc("follow.enroll", { goal: "The importer retries a failed file twice" }), msg("The importer retries a failed file twice now, ten seconds apart. The tests pass.")] },
  ],
  run: ctx => shots(ctx),
};

async function shots({ shoot, seeded, home, cli }) {
  const { DESKTOP, PHONE, openChat, out, until } = kit;
  const ws = key => seeded.workspaces.find(w => w.key === key);
  const from = ws(CALLER.key), made = ws(MADE.key);
  const file = join(home, "fixture-scripts.json");
  const scripts = JSON.parse(await fs.readFile(file, "utf8").catch(() => "{}"));
  const result = { started: true, workspaceId: made.workspaceId, link: `https://app.paseo.sh/h/example/workspace/${made.workspaceId}`, dispatchId: "d-1", title: MADE.title, project: "app", branch: "export-page-month", agent: "Claude · Opus 5.6" };
  scripts[ASK] = [
    { item: { type: "tool_call", callId: "started-ws", name: "mcp__paseo__follow_start_workspace", status: "completed", error: null, detail: { type: "unknown", input: { task: WORDS, title: MADE.title }, output: { output: result } } } },
    msg(`Started "${MADE.title}" with its own agent. It has your words as you wrote them and reports to you there.`),
  ];
  await fs.writeFile(file, JSON.stringify(scripts));
  const prompt = join(home, "started-workspace.txt"); await fs.writeFile(prompt, ASK);
  await cli("send", from.agentId, "--prompt-file", prompt, "--no-wait");
  await until("the agent's reply", async () => (await fs.readFile(join(home, `fixture-history-${from.agentId}.jsonl`), "utf8").catch(() => "")).includes("reports to you there"), { tries: 120, every: 500 });
  const boxes = {};
  for (const [size, vp] of [["desktop", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
    const name = `started-workspace-${size}-${theme}`;
    await shoot(name, vp, theme, async page => {
      await page.setViewportSize(DESKTOP); await openChat(page, CALLER.title, ASK);
      await page.setViewportSize(vp);
      // The card's own label ("<title>. Open. New workspace · …"): the sidebar's row starts with the title too.
      const card = page.locator(`[aria-label^="${MADE.title}. Open"]`).filter({ visible: true }).last();
      // Paseo folds a finished turn behind its summary row; the card is in it.
      await openTurnsFor(page, card);
      await card.waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1500);
      if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`);
      boxes[name] = await card.boundingBox();
    }, { noWide: true, init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  }
  await fs.writeFile(join(out, "started-workspace.json"), JSON.stringify(boxes, null, 1));
}
