// --only pr-copy-link: the PR page's Copy link beside Open on GitHub, idle and Copied, and Copy stack's clipboard.

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["pr-copy-link"],
  review: true,
  traits: ["pr-stats", "prs-api"],
  init: k => { kit = k; },
  run: ({ shoot }) => prCopyLinkShots({ shoot }),
};

const ITEM = "example/app#2201";

/**
 * The PR page with example/app#2201 open: its head's Copy link idle, then pressed (a check and the label "Link copied", no toast, taken the
 * moment it shows with shoot.now, and the clipboard read back), at a phone, 1440 and 2560, light and dark. Logs each
 * shot's button box, for the review marks.
 */
async function prCopyLinkShots({ shoot }) {
  const { PHONE } = kit;
  const url = () => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ "param.item": ITEM, "param.n": String(Date.now()) })}`;
  const boxes = {};
  const button = (page, name) => page.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
  const open = async (page, vp) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize(vp); await kit.openHome(page); await page.goto(url());
    await button(page, "Copy link").waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1200);
  };
  const box = async (name, page, label) => {
    const b = await button(page, label).boundingBox();
    const s = page.viewportSize();
    boxes[name] = { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height), viewport: s };
  };
  for (const theme of ["light", "dark"]) {
    for (const [size, vp] of [["phone", PHONE], ["1440", { width: 1440, height: 960 }], ["2560", { width: 2560, height: 1440 }]]) {
      await shoot(`pr-copy-link-idle-${size}-${theme}`, vp, theme, async page => { await open(page, vp); const w = page.viewportSize().width; await box(`pr-copy-link-idle-${size}-${theme}${w === vp.width ? "" : `-w${w}`}`, page, "Copy link"); });
      await shoot(`pr-copy-link-after-${size}-${theme}`, vp, theme, async page => {
        await open(page, vp);
        await button(page, "Copy link").click();
        await button(page, "Link copied").waitFor({ timeout: 5_000 });
        // The script may shoot a size again wider (its -w2000 pass): name that frame the same way, never over this one.
        const w = page.viewportSize().width;
        const name = `pr-copy-link-copied-${size}-${theme}${w === vp.width ? "" : `-w${w}`}`;
        await box(name, page, "Link copied");
        await shoot.now(name, page, theme);
        const text = await page.evaluate(() => navigator.clipboard.readText());
        if (!/^https:\/\/github\.com\/example\/app\/pull\/2201$/.test(text)) throw new Error(`pr-copy-link: the clipboard holds ${JSON.stringify(text)}, not the PR's URL`);
        await button(page, "Copy link").waitFor({ timeout: 5_000 });
      });
    }
  }
  console.log("pr-copy-link", JSON.stringify(boxes));
}
