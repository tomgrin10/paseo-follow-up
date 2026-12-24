// --only stopped-prompt (a-stopped-prompt-is-not-a-failed-turn): a message took another one's place, and Paseo reports
// the one it dropped as an error on the turn that goes on. acme-ferry-times: the first message had already been read, so
// Home and its chat say nothing failed. acme-harbour-map: the first message never ran, so its row says "Stopped before it
// ran" with the words and Resend, which then sends it. Real sends to the fixture agent. 1440 and 390, light and dark.
import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { homeRow, openHomeRow } from "../ui-home.mjs";

let kit;
const msg = text => ({ item: { type: "assistant_message", text } });
const rpc = (name, input) => ({ rpc: name, input });
const ERROR = "prompt_check: the turn was stopped before its prompt was checked";
const GOES_ON = { key: "sp-on", title: "acme-ferry-times", minute: 40, prompt: "ACME-341: put the winter timetable on the ferry page.", flag: false,
  steps: [rpc("follow.enroll", { goal: "ACME-341 Winter timetable" }), msg("The winter timetable is on the page.")] };
const NEVER_RAN = { key: "sp-never", title: "acme-harbour-map", minute: 30, prompt: "ACME-352: draw the harbour map.", flag: false,
  steps: [rpc("follow.enroll", { goal: "ACME-352 Harbour map" }), msg("The harbour map is drawn; piers are numbered.")] };
const DROPPED = "Add the night boat's pier to the map, with its winter hours.";
const NEXT = "Use the new colours for the piers.";
const REPLY = "The piers have the new colours.";

export default {
  names: ["stopped-prompt"],
  review: true,
  init: k => { kit = k; },
  states: () => [GOES_ON, NEVER_RAN],
  run: ({ shoot, call, seeded, home }) => shots({ shoot, call, seeded, home }),
};

async function shots({ shoot: shootAny, call, seeded, home }) {
  const { DESKTOP, PHONE, inboxTicks, log, openChat, openHome, until } = kit;
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const ws = key => seeded.workspaces.find(w => w.key === key);
  const script = async (agentId, steps) => {
    const file = join(home, "fixture-scripts.json"); const all = JSON.parse(await fs.readFile(file, "utf8"));
    all[`agent:${agentId}`] = steps; await fs.writeFile(file, JSON.stringify(all));
  };
  const rows = async id => (await kit.client.fetchAgentTimeline(id, { direction: "tail", limit: 50, projection: "canonical" })).entries.map(e => e.item);
  // One message, then another that takes its place; the second turn ends with the first one's error.
  const replace = async (key, first) => {
    const { agentId } = ws(key);
    await script(agentId, [...first, { gate: `${key}-held` }]);
    await kit.client.sendMessage(agentId, DROPPED, { messageId: randomUUID() });
    // The gate file says the agent has read this script and is held on it; the chat's row comes earlier.
    await until(`${key}: the first turn held`, async () => fs.access(join(home, `fixture-gated-${key}-held`)).then(() => true, () => false), { tries: 240, every: 250 });
    await script(agentId, [msg(REPLY), { fail: ERROR }]);
    await kit.client.sendMessage(agentId, NEXT, { messageId: randomUUID(), activeTurnBehavior: "interrupt" });
    await until(`${key}: the second turn's end`, async () => (await rows(agentId)).some(i => i.text === REPLY) && !["running", "initializing"].includes((await kit.client.fetchAgent(agentId)).agent?.status), { tries: 240, every: 250 });
  };
  await replace("sp-on", [msg("Adding the pier now.")]);
  await replace("sp-never", []);
  const workspace = async key => (await call("follow.list", {})).workspaces.find(w => w.id === ws(key).workspaceId);
  let saw = null;
  await until(() => `the stopped message's row (${JSON.stringify(saw)})`, async () => {
    saw = (await kit.client.fetchAgentTimeline(ws("sp-never").agentId, { direction: "tail", limit: 50, projection: "canonical" })).entries.map(e => `${e.turnId ?? "no turn"} ${e.item.type} ${String(e.item.text ?? "").slice(0, 20)}`);
    return !!(await workspace("sp-never"))?.undelivered?.length;
  }, { tries: 240, every: 250 });
  await inboxTicks(null, 1);
  const flagged = (await call("follow.inbox-list", {})).rows.filter(r => [ws("sp-on").agentId, ws("sp-never").agentId].includes(r.agentId) && (r.needs || r.brief?.source === "error")).map(r => r.title);
  if (flagged.length) throw new Error(`a stopped prompt flagged ${flagged.join(", ")}`);
  for (const key of ["sp-on", "sp-never"]) { const { hold } = await workspace(key); if (hold) throw new Error(`${key}: a replaced message put it on hold: ${hold}`); }
  if ((await workspace("sp-on"))?.undelivered?.length) throw new Error("a message that ran shows as stopped");
  const noFailure = async (page, name) => { const body = await page.evaluate(() => document.body.innerText); if (/The turn failed|Earlier ask|You stopped the main agent/.test(body)) throw new Error(`${name}: it still says the turn failed`); };
  const park = async page => { page.keepPointer = true; await page.mouse.move(700, 6); await page.waitForTimeout(500); };
  const wide = { ...DESKTOP, height: 960 };
  for (const theme of ["light", "dark"]) for (const [vp, suffix] of [[wide, "desktop"], [PHONE, "phone"]]) {
    await shoot(`sp-home-${suffix}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(wide); await openHome(page); await page.setViewportSize(vp);
      await (await homeRow(page, NEVER_RAN.title)).waitFor();
      if (vp === wide) await park(page); else await page.waitForTimeout(600);
      await noFailure(page, "Home");
    });
    await shoot(`sp-never-ran-${suffix}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(wide); await openHome(page); await page.setViewportSize(vp); await openHomeRow(page, NEVER_RAN.title);
      await page.getByText("Stopped before it ran", { exact: false }).filter({ visible: true }).first().waitFor();
      await page.getByRole("button", { name: /Send it again/ }).filter({ visible: true }).first().scrollIntoViewIfNeeded();
      if (vp === wide) await park(page); else await page.waitForTimeout(600);
      await noFailure(page, "the pane");
    });
    await shoot(`sp-goes-on-${suffix}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(wide); await openChat(page, GOES_ON.title, GOES_ON.prompt); await page.setViewportSize(vp);
      await page.getByText(REPLY).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(600); await noFailure(page, "the chat");
    });
  }
  // Resend sends the words once more, and the row goes.
  const item = (await workspace("sp-never")).undelivered[0];
  await script(ws("sp-never").agentId, [msg("The night boat's pier is on the map, with its winter hours.")]);
  await call("follow.queue-action", { itemId: item.id, action: "retry" });
  await until("Resend arrived once and cleared the row", async () => (await rows(ws("sp-never").agentId)).filter(i => i.type === "user_message" && i.text === DROPPED).length === 2 && !(await workspace("sp-never")).undelivered?.length, { tries: 240, every: 250 });
  log("stopped-prompt: Resend sent the message and cleared its row");
}
