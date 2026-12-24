// --only queue-needs-you: the Needs-you item of a PR its merge queue still can't land after the agent's one try (invariant
// 1235), on Home. One file per scene (AGENTS.md "Screenshots and the gallery"). Every name is invented: example/app, the
// labels `merge` and `merge-blocked`, the queue app `acme-queue`.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
const TITLE = "Invoice totals", ITEM = "The merge queue still can't merge #286";
const FAILED = "Tests failed in batch 12", NEXT = "Fix the failing test invoice-totals and push. The queue tries again by itself.";

export default {
  names: ["queue-needs-you"],
  review: true,
  init: k => { kit = k; },
  states: () => [{ key: "qn-totals", project: "app", title: TITLE, minute: 150, prompt: "APP-231: round invoice totals to the cent.", flag: false,
    steps: [kit.rpc("follow.enroll", { goal: "APP-231 Invoice totals to the cent" }), kit.rpc("follow.register-pr", { repo: "example/app", number: 286, stack: "Invoice totals" }), kit.msg("Opened example/app#286. Ravi approved it.")] }],
  run: ({ shoot, seeded, call, home, out }) => queueNeedsShots({ shoot, seeded, call, home, out }),
};

/** The same failure put back by the queue ("again"), and a queue that is only testing with its label still on ("testing"). */
async function queueNeedsShots({ shoot, seeded, call, home, out }) {
  const { DESKTOP, PHONE, clockFile, log, msg, openHome, setDaemonClock, until } = kit;
  const w = seeded.workspaces.find(x => x.key === "qn-totals"); const results = [];
  const ws = async () => (await call("follow.get", { workspaceId: w.workspaceId })).workspace;
  const now = async () => { const c = JSON.parse(await fs.readFile(clockFile, "utf8")); return Math.round(c.fake + (Date.now() - c.real) * c.rate); };
  const fixture = join(home, "gh-fixture.json");
  const base = JSON.parse(await fs.readFile(fixture, "utf8"))[286].checks;
  const queue = async (title, labels, labelled, next) => {
    const d = JSON.parse(await fs.readFile(fixture, "utf8"));
    d[286] = { ...d[286], labels, labelled: labelled.map(at => ({ label: "merge-blocked", at: new Date(at).toISOString() })), next, checks: [...base, { __typename: "CheckRun", name: "acme-queue", status: "COMPLETED", conclusion: "NEUTRAL", title, detailsUrl: "https://queue.example.com/pr" }] };
    await fs.writeFile(fixture, JSON.stringify(d));
  };
  const scripts = JSON.parse(await fs.readFile(join(home, "fixture-scripts.json"), "utf8"));
  scripts[`agent:${w.agentId}`] = [msg("Fixed the rounding in the invoice-totals test and pushed.")]; await fs.writeFile(join(home, "fixture-scripts.json"), JSON.stringify(scripts));

  await call("follow.set-pr-workflow", { repo: "example/app", mergeQueue: { kind: "label", label: "merge", check: "acme-queue", needsYou: "merge-blocked" } });
  const first = await now();
  await queue(FAILED, ["merge", "merge-blocked"], [first - 60_000], NEXT);
  let batch = null;
  await until("the repair for #286", async () => { await call("follow.refresh", { workspaceId: w.workspaceId }); batch = (await ws())?.batches.find(b => b.state === "pending" && b.tasks.some(t => t.key.startsWith("queue:") && t.title.includes(NEXT))); return !!batch; }, { tries: 240, every: 500 });
  await call("follow.send", { workspaceId: w.workspaceId, batchId: batch.id });
  await until("the repair sent", async () => ["sent", "completed"].includes((await ws())?.batches.find(b => b.id === batch.id)?.state), { tries: 120, every: 500 });
  await call("follow.acknowledge", { agentId: w.agentId, batchId: batch.id, outcome: "completed", result: "Fixed the rounding in the invoice-totals test and pushed." });
  const held = async what => {
    // Past the ten minutes the queue gets to try again.
    await setDaemonClock(await now() + 11 * 60_000);
    await until(what, async () => { await call("follow.refresh", { workspaceId: w.workspaceId }); const x = await ws(); return x?.heldTasks?.some(h => h.held === "capped" && h.task.key.startsWith("queue:")) && x.batches.filter(b => b.tasks.some(t => t.key.startsWith("queue:"))).length === 1; }, { tries: 240, every: 500 });
  };
  const shots = async (state, words) => {
    for (const [size, vp, theme] of [["1440", DESKTOP, "light"], ["1440", DESKTOP, "dark"], ["390", PHONE, "light"]]) {
      const name = `queue-needs-you-${state}-${size}-${theme}`;
      await shoot(name, vp, theme, async page => {
        await openHome(page); if (size === "390") await page.setViewportSize(PHONE);
        // Home can still be drawing its rows under load, and a click on a row it replaces opens nothing: press again then.
        for (let i = 0; ; i++) { await openHomeRow(page, TITLE); if (await page.getByText(ITEM).filter({ visible: true }).first().waitFor({ timeout: 25_000 }).then(() => true, error => { if (i >= 3) throw error; return false; })) break; }
        await page.waitForTimeout(600);
        const text = await page.evaluate(() => document.body.innerText); const missing = [ITEM, ...words].filter(x => !text.includes(x));
        results.push({ shot: name, overflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), ...(missing.length ? { error: `missing: ${missing.join("; ")}` } : {}) });
      });
    }
  };
  await queue("Testing in batch 14", ["merge", "merge-blocked"], [first - 60_000], "");
  await held("the developer's item while the label is still on");
  await shots("testing", ["Testing in batch 14", "merge-blocked is still on"]);
  await queue("Tests failed in batch 15", ["merge", "merge-blocked"], [first - 60_000, await now()], NEXT);
  await held("the developer's item once the queue asked again");
  await until("its new line", async () => { await call("follow.refresh", { workspaceId: w.workspaceId }); return (await ws())?.prs.some(p => p.snapshot?.queueNext === NEXT && p.snapshot?.queueCheck?.title === "Tests failed in batch 15"); }, { tries: 120, every: 500 });
  await shots("failed", ["Tests failed in batch 15", NEXT, "The agent tried once."]);
  await fs.writeFile(join(out, "queue-needs-you.json"), JSON.stringify(results, null, 2));
  const bad = results.filter(r => r.error || r.overflow);
  log(`queue-needs-you: ${results.length} checks, ${bad.length} with an error or overflow${bad.length ? `: ${JSON.stringify(bad)}` : ""}`);
}
