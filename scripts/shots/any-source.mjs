// --only any-source: a source no recipe knows, on a host whose only agent CLI is Codex (docs/morning-brief.md#ask).
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["any-source"],
  review: true,
  traits: ["codex-host", "seed-audit-billing-email"],
  init: k => { kit = k; },
  run: ({ shoot, call, home }) => anySourceShots({ shoot, call, home }),
};

const ID = "mcp:orchard-notes";
/** A real model answers slower than a stand-in; nothing here waits by time. */
const WAIT = { tries: 720, every: 250 };

/**
 * Found, previewed (the notes need a space's id that only another read gives), on, the next morning, and after the
 * server renamed its tool and wants another input. Every server, space and note is invented.
 */
async function anySourceShots({ shoot, call, home }) {
  const { BASE, DESKTOP, PHONE, VIEW, log, openSettingsAt, scrollsSideways, setDaemonClock, sourcesOn, until } = kit;
  const row = async () => { const v = await call("follow.brief-sources", {}); return (v.sources ?? v.view?.sources ?? []).find(s => s.id === ID); };
  const calls = async () => { const f = join(home, "notes-calls.jsonl"); const t = (await fs.readFile(f, "utf8")).trim(); await fs.writeFile(f, ""); return t.split("\n").filter(Boolean).map(l => JSON.parse(l)); };
  const states = async (name, ready) => {
    for (const [device, vp, theme] of [["desktop", DESKTOP, "light"], ["desktop", DESKTOP, "dark"], ["phone", PHONE, "light"], ["phone", PHONE, "dark"]]) await shoot(`any-source-${name}-${device}-${theme}`, vp, theme, async page => {
      await openSettingsAt(page, "brief", vp);
      const label = page.getByText("orchard-notes", { exact: true }).filter({ visible: true }).first();
      await label.waitFor({ timeout: 60_000 });
      await page.getByText(ready).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await label.evaluate(e => e.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(400);
      if (await scrollsSideways(page)) throw new Error(`${name}: Sources scrolls sideways`);
    });
  };
  await sourcesOn(call, home);
  await call("follow.set-agent-setting", { role: "about", entry: { provider: "codex", model: process.env.FOLLOW_SHOTS_REAL_CODEX ? "gpt-6-luna" : null } });
  await call("follow.brief-sources", { check: true });
  await until("Codex's server in Sources", async () => !!await row(), WAIT);
  await states("found", /^Preview$/);

  await calls();
  await call("follow.set-brief-sources", { preview: ID });
  await until("the preview", async () => { const r = await row(); if (r?.asked?.error) throw new Error(`preview: ${r.asked.error}`); return !!r?.asked; }, WAIT);
  log(`any-source preview read ${JSON.stringify(await calls())}`);
  await states("preview", /would add/);

  await call("follow.set-brief-sources", { on: { [ID]: true } });
  await setDaemonClock(BASE + VIEW + 86_400_000);
  await call("follow.set-brief-sources", { retry: ID });
  await until("the next morning's read", async () => { const r = await row(); if (r?.asked?.error) throw new Error(`morning: ${r.asked.error}`); return r?.asked && !r.asked.preview; }, WAIT);
  log(`any-source next morning read ${JSON.stringify(await calls())}`);
  await states("on", /^Found \d+ for you|^Nothing for you/);

  // The server's update: the tool has a new name, its inputs are nested, and one more is required.
  await fs.writeFile(join(home, "notes-shape"), "renamed");
  await setDaemonClock(BASE + VIEW + 2 * 86_400_000);
  const before = (await row()).asked.at;
  await call("follow.set-brief-sources", { check: true });
  await until("the fresh list", async () => !(await call("follow.brief-sources", {})).checking, WAIT);
  await call("follow.set-brief-sources", { retry: ID });
  await until("the read worked out again", async () => { const r = await row(); if (r?.asked?.error && r.asked.at !== before) throw new Error(`repair: ${r.asked.error}`); return !!r?.asked?.fixedAt; }, WAIT);
  log(`any-source after the server's update read ${JSON.stringify(await calls())}`);
  await states("again", /worked out how to read it again/);
}
