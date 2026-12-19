// --only ask-picture (invariant 1071, ask-links-reach-the-card): an agent ends its turn with a needs_you decision that
// links a render by path. Before the fix the question card on a phone showed only the options; after it, the picture
// shows on the card at the column's width, with its title row under it. Writes ask-picture.json (the box of the title row under the picture in
// each shot, for the red box). All data fictional.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openHomeRow } from "../ui-home.mjs";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const SPEC = { key: "ask-picture", title: "Export layouts", minute: 202, prompt: "ACME-412: a wide and a narrow export layout." };
const ASK = "Which export layout should ship?";

export default {
  names: ["ask-picture"],
  review: true,
  init: k => { kit = k; },
  // The agent's folder is the fixture repository every seeded workspace shares; the render sits inside it. Written
  // when the seed reads the states, long before the agent's turn makes the call.
  states: () => {
    fixtures = kit.writeCardFixtures(join(tmpdir(), "follow-up-shots-fixture", "app"));
    return [{ ...SPEC, steps: [rpc("follow.enroll", { goal: "ACME-412 Export layouts" }), msg("Both layouts render. One decision waits on you."),
      rpc("follow.needs-you", { kind: "decision", ask: ASK,
        decisions: [{ question: ASK, options: [{ label: "Wide", consequence: "Fits the new dashboard" }, { label: "Narrow", consequence: "Fits phones" }], recommend: 0 }],
        links: [{ label: "Both layouts side by side", path: "ui/after-1.png" }] })] }];
  },
  run: ({ shoot }) => shots({ shoot }),
};
let fixtures;

async function shots({ shoot }) {
  const { PHONE, openHome, out } = kit;
  await fixtures;
  const boxes = {};
  for (const theme of ["light", "dark"]) {
    const name = `ask-picture-phone-${theme}`;
    await shoot(name, { ...PHONE, height: 1100 }, theme, async page => {
      await openHome(page); await page.setViewportSize({ ...PHONE, height: 1100 }); await openHomeRow(page, SPEC.title);
      await page.getByText(ASK).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      const picture = page.getByRole("button", { name: /^Both layouts side by side, / }).filter({ visible: true }).first();
      await picture.waitFor({ timeout: 60_000 }); await page.waitForTimeout(1500);
      if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`);
      boxes[name] = await picture.boundingBox();
    });
  }
  await fs.writeFile(join(out, "ask-picture.json"), JSON.stringify(boxes, null, 1));
}
