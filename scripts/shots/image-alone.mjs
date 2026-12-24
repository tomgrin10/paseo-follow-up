// --only image-alone (an-image-alone-is-enough): an image with no words is enough to send. Something else on a
// question, New, Home's search and the Assistant's box, each holding one image and nothing typed, then the answered
// question with its picture. Desktop and a 390x844 phone, light and dark. `--ia-before` shoots the fields on main.
import { openHomeRow } from "../ui-home.mjs";
import { questionRow } from "../ui-question-card.mjs";

let kit;
export default {
  names: ["image-alone"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call }) => shots({ shoot, call }),
};

async function shots({ shoot: shootAny, call }) {
  const { DESKTOP, PHONE, failures, log, openChat, openHome, pick } = kit;
  const before = process.argv.includes("--ia-before");
  const lone = pick("ny-lone");
  const one = l => l.filter({ visible: true }).first();
  const check = (name, okay) => { if (!okay && !before) failures.push(`image-alone: ${name}`); log(`image-alone ${okay ? "ok" : "no"}: ${name}`); };
  const shoot = (name, vp, theme, drive) => shootAny(`${before ? "before-ia" : "ia"}-${name}`, vp, theme, drive, { noWide: "an answer sent on the first copy would show on the second",
    init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  /** Pastes one drawn screenshot of an empty key list. */
  const paste = (field, name) => field.evaluate(async (el, name) => {
    const c = document.createElement("canvas"); c.width = 640; c.height = 400; const g = c.getContext("2d");
    g.fillStyle = "#f6f7f9"; g.fillRect(0, 0, 640, 400); g.fillStyle = "#27415f"; g.fillRect(0, 0, 640, 44);
    g.fillStyle = "#fff"; g.font = "600 18px sans-serif"; g.fillText("acme · API keys", 18, 28);
    for (let r = 0; r < 4; r++) { g.fillStyle = "#fff"; g.fillRect(24, 68 + r * 78, 592, 62); g.fillStyle = r === 1 ? "#c4442e" : "#4b8f63"; g.fillRect(44, 92 + r * 78, 14, 14); g.fillStyle = "#2b3440"; g.font = "500 17px sans-serif"; g.fillText(["staging", "production (missing)", "preview", "local"][r], 74, 105 + r * 78); }
    const blob = await new Promise(resolve => c.toBlob(resolve, "image/png"));
    const data = new DataTransfer(); data.items.add(new File([blob], name, { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, name);
  /** On as the developer sees it: isEnabled() passes a greyed Pressable, whose only sign is aria-disabled. */
  const on = async button => { const until = Date.now() + 10_000; let off = true; while (off && Date.now() < until) { off = await button.getAttribute("aria-disabled") === "true"; if (off) await button.page().waitForTimeout(150); } return !off; };
  const settle = async (page, name) => {
    await page.waitForTimeout(700);
    check(`${name}: no sideways scroll`, await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 1);
    log(`${name}: ${JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("[aria-label],[role=button],textarea")].filter(e => /^(Your answer to|Send|Remove |View image|Start)/.test(e.getAttribute("aria-label") || e.textContent || "") && e.getClientRects().length).map(e => { const r = e.getBoundingClientRect(); return [(e.getAttribute("aria-label") || e.textContent).slice(0, 50), Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; })))}`);
  };
  const home = async (page, vp) => { await openHome(page); if (vp.width < 768) { await page.setViewportSize(vp); await page.waitForTimeout(300); } };
  await call("follow.overseer-start", {});
  const each = [["light", "desktop", DESKTOP], ["light", "phone", PHONE], ["dark", "desktop", DESKTOP], ["dark", "phone", PHONE]];
  for (const [theme, device, vp] of each) {
    const name = s => `${s}-${device}-${theme}`;
    await shoot(name("question"), vp, theme, async page => {
      await home(page, vp); await openHomeRow(page, lone.title);
      await one(page.getByRole("radio", { name: /^Something else/ })).click();
      await paste(one(page.getByLabel(/^Your answer to Q1/)), "staging-keys.png");
      const x = one(page.getByRole("button", { name: "Remove staging-keys.png" })); await x.waitFor();
      await x.evaluate(el => el.scrollIntoView({ block: "center" }));
      check(`${name("question")}: Send is on`, before || await on(one(page.getByRole("button", { name: /^Send your Q1 answer/ }))));
      await settle(page, name("question"));
    });
    await shoot(name("new"), vp, theme, async page => {
      await home(page, vp);
      await page.getByRole("button", { name: /^Dispatch( \(.+\))?$/ }).filter({ visible: true }).last().click();
      const dialog = one(page.locator('[role="dialog"][aria-label="Dispatch"]')); await dialog.waitFor();
      await paste(one(dialog.getByRole("textbox", { name: "Task" })), "staging-keys.png");
      await one(dialog.getByRole("button", { name: "Remove staging-keys.png" })).waitFor();
      if (!before) await one(dialog.getByText("The agent reads the task from it.")).waitFor({ timeout: 10_000 });
      await one(dialog.getByRole("button", { name: "Start in app" })).click();
      check(`${name("new")}: Create PR is on`, before || await on(one(dialog.getByRole("button", { name: /^Create PR/ }))));
      await settle(page, name("new"));
    });
    await shoot(name("search"), vp, theme, async page => {
      await home(page, vp);
      await paste(one(page.getByRole("textbox", { name: /Search/ })), "staging-keys.png");
      await one(page.getByRole("button", { name: "Remove staging-keys.png" })).waitFor();
      check(`${name("search")}: Send to the Assistant is on`, before || await on(one(page.getByRole("button", { name: "Send to the Assistant" }))));
      await settle(page, name("search"));
    });
    await shoot(name("assistant"), vp, theme, async page => {
      await home(page, vp); await one(page.getByRole("button", { name: /^Assistant\. / })).click();
      await paste(one(page.getByRole("textbox", { name: "Reply to the Assistant" })), "staging-keys.png");
      await one(page.getByRole("button", { name: "Remove staging-keys.png" })).waitFor();
      check(`${name("assistant")}: Send is on`, before || await on(one(page.getByRole("button", { name: /^Send$/ }))));
      await settle(page, name("assistant"));
    });
  }
  if (before) return;
  // Answered once; its workspace then leaves Needs you, so each shot opens it from its chat (desktop) or Home's search.
  let sent = false;
  for (const [theme, device, vp] of each) await shoot(`answered-${device}-${theme}`, vp, theme, async page => {
    if (!sent) {
      await openHome(page); await openHomeRow(page, lone.title); await one(page.getByRole("radio", { name: /^Something else/ })).click();
      await paste(one(page.getByLabel(/^Your answer to Q1/)), "staging-keys.png");
      const send = one(page.getByRole("button", { name: /^Send your Q1 answer/ }));
      check("answered: Send turns on", await on(send)); await send.click(); sent = true;
      await one(page.getByText("Sending to the main agent")).waitFor({ timeout: 10_000 });
    }
    if (vp.width < 768) {
      await home(page, vp); await one(page.getByRole("textbox", { name: /Search/ })).fill(lone.title);
      await one(page.getByRole("button", { name: new RegExp(`^${lone.title}`) })).click();
    } else { await openChat(page, lone.title, lone.prompt); await page.getByRole("button", { name: "Follow-up", exact: true }).last().click(); }
    await one(page.getByRole("tab", { name: /^Questions/ })).click(); await questionRow(page, "Q1").click();
    const picture = one(page.getByRole("button", { name: /^View image/ }));
    check(`answered-${device}-${theme}: the picture shows`, await picture.waitFor({ timeout: 15_000 }).then(() => true, () => false));
    await settle(page, `answered-${device}-${theme}`);
  });
}
