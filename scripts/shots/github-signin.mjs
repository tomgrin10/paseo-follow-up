// --only github-signin: Settings → Pull requests → GitHub (docs/prs.md#signing-in-from-settings), every state: signed
// out (and the Pull requests card's button and the Pull requests page's row that lead here), asking for a code, the code, done, ran out, cancelled on
// GitHub, no connection, gh stopped, a refused login, no gh. gh and GitHub are stand-ins here (the account, code and
// tokens are invented) and no login of this computer is read. 1440 light and dark, and the phone.
// --only github-signin-variable: the same section when GitHub refuses a GH_TOKEN Paseo was started with.
// --only github-signin-locked: the same section, and the Pull requests page's row, when gh gives no token (a locked keyring).
// --only github-signin-no-keyring: the same when Paseo has no session bus, so gh can't reach the keyring at all.
// Checks: no sideways scroll, no token on the page, no sign-in before a press. Writes github-signin.json, with the
// pixels of what each shot is about, so scripts can draw a box around it.
import * as fs from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
let gh = null;
const GOOD = "invented-good-token", OLD = "invented-refused-token", CODE = "ACME-1234";
/** The scene in which gh gives no token: its shots are named after it. */
const silentGh = () => ["locked", "no-keyring"].find(n => kit.only.includes(`github-signin-${n}`));
const active = () => kit?.only?.some(n => n.startsWith("github-signin"));

/** gh as the scene sets it: `login` is on, refused or signed-out; `next` is what the next sign-in does. It starts on: the seed's PRs are read first. */
const fakeGh = dir => `#!/usr/bin/env node
const fs = require("node:fs"), at = f => { try { return fs.readFileSync(${JSON.stringify(dir)} + "/" + f, "utf8").trim(); } catch { return ""; } };
const [a, b] = process.argv.slice(2), login = at("login");
if (a !== "auth") process.exit(1);
if (b === "token") { if (login === "locked") process.kill(process.pid, "SIGKILL"); if (login === "signed-out") process.exit(1); console.log(login === "on" ? ${JSON.stringify(GOOD)} : ${JSON.stringify(OLD)}); process.exit(0); }
if (b === "status") { if (login !== "signed-out") console.log("github.com\\n  ✓ Logged in to github.com account alice (keyring)"); process.exit(0); }
if (b !== "login") process.exit(1);
fs.appendFileSync(${JSON.stringify(dir)} + "/runs", "login\\n");
const stop = text => { console.error(text); process.exit(1); }, next = at("next");
if (next === "offline") stop("error connecting to github.com");
if (next === "failed") stop("failed to save the login: no space left on device");
if (next !== "silent") console.error("\\n! First copy your one-time code: ${CODE}\\nOpen this URL to continue in your web browser: https://github.com/login/device");
setInterval(() => {
  const answer = at("answer");
  if (answer === "denied") stop("failed to authenticate via web browser: access_denied");
  if (answer === "expired") stop("failed to authenticate via web browser: context deadline exceeded");
  if (answer === "yes") { fs.writeFileSync(${JSON.stringify(dir)} + "/login", "on"); console.error("✓ Authentication complete.\\n✓ Logged in as alice"); process.exit(0); }
}, 50);
`;

export default {
  names: ["github-signin", "github-signin-variable", "github-signin-locked", "github-signin-no-keyring"],
  review: true,
  traits: ["seed-audit-billing-email"],
  init: k => { kit = k; },
  env: async ({ bin, github }) => {
    const dir = join(bin, "..", "github-signin"); await fs.mkdir(dir, { recursive: true });
    const path = join(bin, "gh-signin"), set = (name, value) => fs.writeFile(join(dir, name), value);
    await set("login", "on"); await set("next", ""); await set("answer", "");
    await fs.writeFile(path, fakeGh(dir)); await fs.chmod(path, 0o700);
    // In front of the script's fake GitHub: it says whose login this is and refuses the old token once the scene runs
    // (`refuse`); every other read goes on to the fixture with the token of its repository's owner.
    let refuse = false, good = true;
    const server = createServer(async (req, res) => {
      let body = ""; for await (const chunk of req) body += chunk;
      const send = (status, text) => { res.writeHead(status, { "content-type": "application/json" }).end(text); };
      if (refuse && !(good && req.headers.authorization === `bearer ${GOOD}`)) return send(401, JSON.stringify({ message: "Bad credentials" }));
      if (req.url === "/user") return send(200, JSON.stringify({ login: "alice" }));
      const owner = req.method === "POST" ? JSON.parse(body || "{}").variables?.owner : /^\/repos\/([^/]+)\//.exec(req.url)?.[1];
      const answer = await fetch(`${github.url}${req.url}`, { method: req.method, headers: { "content-type": "application/json", authorization: `bearer fixture-token-${owner}` }, ...(body ? { body } : {}) });
      send(answer.status, await answer.text());
    });
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    gh = { path, set, refuse: () => { refuse = true; }, revoke: () => { good = false; }, runs: async () => (await fs.readFile(join(dir, "runs"), "utf8").catch(() => "")).split("\n").filter(Boolean).length, close: () => { server.closeAllConnections(); server.close(); } };
    return { FOLLOW_UP_GH_BIN: path, FOLLOW_UP_GITHUB_API: `http://127.0.0.1:${server.address().port}`, ...(kit.only.includes("github-signin-variable") ? { GH_TOKEN: OLD } : {}),
      // A session bus address nobody listens on: Paseo has one, and nothing of this computer is reached.
      ...(silentGh() === "locked" ? { DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent/github-signin-bus" } : {}) };
  },
  run: ctx => active() ? signInShots(ctx) : undefined,
};

async function signInShots({ shoot, call, out, seeded, billing }) {
  const { DESKTOP, PHONE, fail, openChat, openSettingsAt } = kit;
  const results = [];
  const visible = l => l.filter({ visible: true }).first();
  const id = name => page => visible(page.getByTestId(name));
  const pixels = async (page, marks) => {
    const scale = await page.evaluate(() => window.devicePixelRatio), boxes = [];
    for (const mark of marks) { const b = await mark(page).boundingBox(); if (b) boxes.push([b.x - 6, b.y - 6, b.width + 12, b.height + 12].map(v => Math.max(0, Math.round(v * scale))).join(",")); }
    return boxes;
  };
  const each = async (name, marks, open, before) => {
    for (const [device, vp, themes] of [["1440", DESKTOP, ["light", "dark"]], ["phone", PHONE, silentGh() ? ["light", "dark"] : ["dark"]]]) for (const theme of themes) {
      const shot = `github-signin-${name}-${device}-${theme}`;
      await before?.();
      await shoot(shot, vp, theme, async page => {
        await open(page, vp);
        await page.waitForTimeout(600);
        const bad = await page.evaluate(tokens => document.documentElement.scrollWidth > window.innerWidth + 1 || tokens.some(t => document.body.innerText.includes(t)), [GOOD, OLD]);
        results.push({ shot, ok: !bad, boxes: await pixels(page, marks) });
      }, { noWide: true });
    }
  };
  /** The section in one state: `shows` is its test id; `act`, what a person presses first. */
  const state = (name, shows, { marks = [id(shows)], act, before } = {}) => each(name, marks, async (page, vp) => {
    await openSettingsAt(page, "connections", vp);
    if (act) await act(page);
    await id(shows)(page).waitFor({ timeout: 30_000 });
  }, before);
  const until = async (check, label) => {
    const end = Date.now() + 60_000;
    while (!(await check())) { if (Date.now() > end) fail(`github-signin: timed out waiting for ${label}`); await new Promise(r => setTimeout(r, 200)); }
  };
  /** Every press answers at once; what gh and GitHub said comes in a later read. */
  const send = action => call("follow.github-signin", { action });
  const step = state => until(async () => (await send("read")).step?.state === state, state);
  const ask = async action => { let v = await send(action); await until(async () => !(v = await send("read")).looking, "the look at the login"); return v; };
  const ended = async (answer, state) => { await gh.set("answer", ""); await gh.set("next", ""); await send("start"); await step("code"); await gh.set("answer", answer); await step(state); };
  try {
    gh.refuse();
    if (kit.only.includes("github-signin-variable")) { await ask("check"); await state("variable", "github-variable"); if (await gh.runs()) fail("github-signin: signed in over a GH_TOKEN"); return; }
    const silent = silentGh();
    if (silent) {
      await gh.set("login", "locked"); gh.revoke(); // the token the worker kept from its start no longer works: it asks gh for one
      const said = await ask("check");
      if (said.login !== "no-token" || said.keyring !== (silent === "locked")) fail("github-signin: a gh that gives no token wasn't noticed");
      await state(silent, "github-no-token");
      const title = page => visible(page.getByText("The GitHub CLI didn't hand over its login", { exact: true }));
      await each(`${silent}-pull-requests-page`, [title], async (page, vp) => { await openSettingsAt(page, "prs", vp); await title(page).waitFor({ timeout: 60_000 }); });
      if (await gh.runs()) fail("github-signin: signed in over a login gh didn't hand over");
      return;
    }
    await gh.set("login", "signed-out"); await ask("check");
    await state("signed-out", "github-signed-out");
    const w = seeded.workspaces.find(w => w.key === "billing");
    await call("follow.refresh", { workspaceId: w.workspaceId });
    await until(async () => (await call("follow.get", { workspaceId: w.workspaceId })).workspace?.githubOff === "signed-out", "the workspace to know GitHub is off");
    const button = page => visible(page.getByRole("button", { name: "Sign in to GitHub", exact: true }));
    await each("from-pull-requests", [button], async (page, vp) => {
      await openChat(page, "Billing retries", billing.prompt);
      await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
      await page.setViewportSize(vp);
      await button(page).waitFor({ timeout: 60_000 }); await button(page).scrollIntoViewIfNeeded();
    });
    if (await gh.runs()) fail("github-signin: gh signed in before anyone pressed the button");
    // The Pull requests page says it too, with the way to Connections.
    const off = page => visible(page.getByText("GitHub isn't signed in on this computer", { exact: true }));
    await each("pull-requests-page", [off, page => visible(page.getByText("Open Connections", { exact: true }))], async (page, vp) => { await openSettingsAt(page, "prs", vp); await off(page).waitFor({ timeout: 60_000 }); });
    await gh.set("next", "silent");
    const press = page => page.getByTestId("github-action").filter({ visible: true }).first().click({ timeout: 60_000 });
    await state("starting", "github-starting", { act: press, before: () => ask("cancel") });
    await ask("cancel"); await gh.set("next", "");
    await send("start"); await step("code");
    if ((await send("read")).step?.code !== CODE) fail("github-signin: another code than gh's");
    await state("code", "github-code", { marks: [id("github-code"), id("github-open"), id("github-access")] });
    await gh.set("answer", "yes"); await step("done");
    await state("done", "github-done");
    await gh.set("login", "refused"); gh.revoke();
    if ((await ask("check")).login !== "refused") fail("github-signin: a refused login wasn't noticed");
    await ask("cancel");
    await state("refused", "github-refused");
    await gh.set("login", "signed-out"); await ask("check");
    await ended("denied", "denied"); await state("denied", "github-denied");
    await ended("expired", "expired"); await state("expired", "github-expired");
    for (const next of ["offline", "failed"]) { await gh.set("next", next); await send("start"); await step(next); await state(next, `github-${next}`); }
    await ask("cancel"); await fs.rm(gh.path); await ask("check");
    await state("missing", "github-missing");
  } finally {
    gh.close();
    await fs.writeFile(join(out, "github-signin.json"), JSON.stringify(results, null, 2));
  }
  const bad = results.filter(r => !r.ok);
  if (bad.length) fail(`github-signin: overflow or a token on the page in ${bad.map(r => r.shot).join(", ")}`);
}
