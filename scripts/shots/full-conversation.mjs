// --only full-conversation (a-full-conversation-is-compacted-never-retried): acme-ferry-times: the conversation is full,
// so its card says Compact and continue; pressing it on the phone sends /compact and then, once each and in order, what
// was refused. acme-harbour-map: Smart Session compacts it by itself, so its row only says Compacting…. acme-pier-signs:
// compacting failed. acme-tide-tables: another error that came back the same after Retry, and the agent whose message
// the ferry agent never read, told so once. Real sends to the fixture agent. 1440 and 390, light and dark.
import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { homeRow } from "../ui-home.mjs";

let kit;
const msg = text => ({ item: { type: "assistant_message", text } });
const rpc = (name, input) => ({ rpc: name, input });
const FULL = "Prompt is too long";
const OTHER = "The timetable service refused the request: schema version 3 isn't supported";
const scene = (key, title, minute, prompt, goal, reply) => ({ key, title, minute, prompt, flag: false, steps: [rpc("follow.enroll", { goal }), msg(reply)] });
const CARD = scene("fc-card", "acme-ferry-times", 40, "ACME-361: put the spring timetable on the ferry page.", "ACME-361 Spring timetable", "The spring timetable is on the page.");
const SMART = scene("fc-smart", "acme-harbour-map", 30, "ACME-362: number the piers on the map.", "ACME-362 Numbered piers", "The piers are numbered.");
const TRIED = scene("fc-tried", "acme-pier-signs", 25, "ACME-363: write the signs for the new pier.", "ACME-363 Pier signs", "The signs are written.");
const AGAIN = scene("fc-again", "acme-tide-tables", 20, "ACME-364: bring in the tide tables.", "ACME-364 Tide tables", "The tide tables are in.");
const ASKS = ["Add the night boat to the timetable, with its winter hours.", "Pier 7 has new tide limits: low water is 40 cm deeper.", "Then check the Sunday times."];

export default {
  names: ["full-conversation"],
  review: true,
  init: k => { kit = k; },
  states: () => [CARD, SMART, TRIED, AGAIN],
  run: ({ shoot, call, seeded, home }) => shots({ shoot, call, seeded, home }),
};

async function shots({ shoot: shootAny, call, seeded, home }) {
  const { DESKTOP, PHONE, clockFile, inboxTicks, log, openChat, openHome, setDaemonClock, until } = kit;
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const id = s => seeded.workspaces.find(w => w.key === s.key).agentId;
  const script = async patch => { const file = join(home, "fixture-scripts.json"); await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, "utf8")), ...patch })); };
  const rows = async agentId => (await kit.client.fetchAgentTimeline(agentId, { direction: "tail", limit: 80, projection: "canonical" })).entries.map(e => e.item);
  const textOf = i => i.agentMessage?.text ?? i.text ?? "";
  const idle = async agentId => !["running", "initializing"].includes((await kit.client.fetchAgent(agentId)).agent?.status);
  const send = async (agentId, text, options = {}) => {
    const messageId = randomUUID(), before = (await rows(agentId)).length;
    await kit.client.sendMessage(agentId, text, { messageId, ...options });
    await until(`the turn for "${text.slice(0, 30)}" ended`, async () => (await rows(agentId)).length >= before + 2 && await idle(agentId), { tries: 240, every: 250 });
  };
  const row = async s => (await call("follow.inbox-list", {})).rows.find(r => r.agentId === id(s));
  // The saved card: Home's list doesn't carry its id.
  const cardOf = async s => JSON.parse(await fs.readFile(join(home, "plugin-data", "follow-up", "inbox.json"), "utf8").catch(() => "{}")).entries?.[id(s)]?.brief ?? null;
  /** What `act` leads to: the agent's next card, never the one it had. */
  const cardAfter = async (s, ask, act) => {
    const before = (await cardOf(s))?.id;
    await act();
    await until(`${s.title}: ${ask}`, async () => { const b = await cardOf(s); return b?.state === "open" && b.id !== before && b.ask.includes(ask); }, { tries: 240, every: 250 });
  };
  const retry = async s => call("follow.brief-action", { agentId: id(s), briefId: (await cardOf(s)).id, move: "retry", answerId: randomUUID() });

  // The harness clock is pinned, so the queue's quiet window would never end: here it runs at its real speed.
  const clock = JSON.parse(await fs.readFile(clockFile, "utf8"));
  await setDaemonClock(Math.round(clock.fake + (Date.now() - clock.real) * clock.rate), 1);

  // The ferry agent: full, with the developer's, another agent's and the developer's next message refused.
  await script({ [`agent:${id(CARD)}`]: [{ fail: FULL }], [`agent:${id(TRIED)}`]: [{ fail: FULL }], [`agent:${id(AGAIN)}`]: [{ fail: OTHER }], [`agent:${id(SMART)}`]: [{ fail: FULL }] });
  await send(id(CARD), ASKS[0]); await send(id(CARD), ASKS[1], { sourceAgentId: id(AGAIN) });
  await cardAfter(CARD, "The conversation is full", () => send(id(CARD), ASKS[2]));
  const notices = async () => (await rows(id(AGAIN))).filter(i => i.type === "user_message" && textOf(i).startsWith("Follow-up notice: "));
  await until("the tide agent heard that its message was refused", async () => (await notices()).length === 1 && await idle(id(AGAIN)), { tries: 480, every: 250 });
  // Another error, back the same after Retry.
  await cardAfter(AGAIN, "The turn failed", () => send(id(AGAIN), "Bring in the spring tides too."));
  await cardAfter(AGAIN, "Failed again after Retry", () => retry(AGAIN));
  // Compacting failed too: the fixture refuses /compact as well.
  await cardAfter(TRIED, "The conversation is full, so", () => send(id(TRIED), "Add a sign for pier 9."));
  await cardAfter(TRIED, "compacting it failed", () => retry(TRIED));
  // Smart Session says it handles this, then that it is at it.
  const smart = join(home, "plugin-data", "smart-session", "compactions.json");
  await fs.mkdir(dirname(smart), { recursive: true });
  const provider = (await kit.client.fetchAgent(id(SMART))).agent.provider;
  await fs.writeFile(smart, JSON.stringify({ version: 1, handlesFull: true, handlesFullFor: [provider], items: [] }));
  await send(id(SMART), "Number pier 12 as well.");
  await fs.writeFile(smart, JSON.stringify({ version: 1, handlesFull: true, handlesFullFor: [provider], items: [{ id: "c1", agentId: id(SMART), origin: "full", state: "sending", createdAt: new Date().toISOString(), confirmedAt: null, error: null }] }));
  await until("the harbour row says Compacting…", async () => (await row(SMART))?.compacting === true, { tries: 100, every: 250 });
  await inboxTicks(null, 1);
  if ((await row(SMART)).needs) throw new Error("Smart Session's compaction still flagged the agent");

  const park = async page => { page.keepPointer = true; await page.mouse.move(700, 6); await page.waitForTimeout(500); };
  const wide = { ...DESKTOP, height: 960 };
  const chat = async (page, s, words, vp) => {
    await page.setViewportSize(wide); await openChat(page, s.title, s.prompt); await page.setViewportSize(vp);
    await page.getByText(words, { exact: false }).filter({ visible: true }).last().waitFor({ timeout: 60_000 });
    if (vp === wide) await park(page); else await page.waitForTimeout(600);
  };
  for (const theme of ["light", "dark"]) for (const [vp, suffix] of [[PHONE, "phone"], [wide, "desktop"]]) {
    await shoot(`fc-home-${suffix}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(wide); await openHome(page); await page.setViewportSize(vp);
      const quiet = await homeRow(page, SMART.title); await quiet.waitFor(); await quiet.evaluate(el => el.scrollIntoView({ block: "center" }));
      if (vp === wide) await park(page); else await page.waitForTimeout(600);
    });
    await shoot(`fc-card-${suffix}-${theme}`, vp, theme, page => chat(page, CARD, "Compact and continue", vp));
    await shoot(`fc-tried-${suffix}-${theme}`, vp, theme, page => chat(page, TRIED, "compacting it failed", vp));
    await shoot(`fc-again-${suffix}-${theme}`, vp, theme, page => chat(page, AGAIN, "Failed again after Retry", vp));
  }
  // The real button, on the phone. /compact makes room; each refused message then runs. Another agent's arrives with
  // Paseo's marker line, so its reply is scripted by the agent.
  await script({ "/compact": [{ item: { type: "compaction", status: "completed", trigger: "manual" } }], [ASKS[0]]: [msg("The night boat is on the timetable.")], [`agent:${id(CARD)}`]: [msg("Pier 7 has its new limits.")], [ASKS[2]]: [msg("Sunday's times are right.")] });
  const start = (await rows(id(CARD))).length;
  const after = async () => (await rows(id(CARD))).slice(start).map(textOf).filter(t => t === "/compact" || ASKS.includes(t));
  await shoot("fc-pressed-phone-light", PHONE, "light", async page => {
    await chat(page, CARD, "Compact and continue", PHONE);
    await page.getByRole("button", { name: "Compact and continue" }).filter({ visible: true }).last().click();
    await until("every refused message ran once more", async () => (await after()).length >= 4 && await idle(id(CARD)), { tries: 720, every: 250 });
    await page.getByText("Sunday's times are right.").filter({ visible: true }).last().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(600);
  });
  await new Promise(resolve => setTimeout(resolve, 20_000));
  const got = await after();
  if (JSON.stringify(got) !== JSON.stringify(["/compact", ...ASKS])) throw new Error(`after the button the agent got ${JSON.stringify(got)}`);
  if ((await notices()).length !== 1) throw new Error("the tide agent was told more than once");
  log(`full-conversation: /compact, then ${ASKS.length} refused messages once each, in order; the other agent told once`);
}
