// Invariant 468 `a-catalog-copy-stays-reviewed`, the installer's half (server/update-watchdog.mjs): a copy from Paseo's
// plugin list updates through Paseo to the reviewed version. When that version turns out bad it goes back through npm,
// only to the very file that ran before, and never ends with no Follow-up. The next reviewed version brings it back to
// the list. The fake daemon keeps Paseo's rules: a plugin-list row takes only the list's version, a remove deletes the
// plugin's settings, an id that is configured refuses an install, and each install has its own lockfile on disk.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CATALOG_HOME, SETTINGS_COPY, SWITCH_PENDING, finishSwitch, readCatalogHome } from "../server/catalog-home";
import * as watchdog from "../server/update-watchdog.mjs";
import { fileTempDir, rmSync } from "./support/store-temp-dir";

const REGISTRY = { url: "https://plugins.example.test", id: "acme/follow-up" };
const hash = (version: string) => `sha512-${version}`;
type Row = { version: string; listed: boolean; path: string; status: string };
type World = {
  row: Row | null; pin: string; calls: string[]; dir: string; settings: string;
  /** Versions whose worker reports an error; hashes npm serves (null: no answer) or installs instead of the real ones. */
  bad: Set<string>; served: Map<string, string | null>; installs: Map<string, string>;
  /** Called before each daemon call: throw to refuse it, or change the world. */
  before?: (call: string) => void;
  /** The worker hasn't reported in yet. */ silent?: () => boolean;
  /** The kept settings can't be written back (a full disk). */ diskFull?: boolean;
  /** Paseo's remove leaves a folder in display.json's place, so putting the settings back stops halfway. */ jam?: boolean;
};

function world(o: { listed: boolean; version?: string; pin: string }): World {
  const dir = fileTempDir("catalog-copy-");
  const w: World = { row: null, pin: o.pin, calls: [], dir, settings: join(dir, "plugin-settings", "follow-up"), bad: new Set(), served: new Map(), installs: new Map() };
  put(w, o.version ?? "3.0.0", o.listed);
  mkdirSync(w.settings, { recursive: true });
  writeFileSync(join(w.settings, "display.json"), JSON.stringify({ home_sort: "changed-by-hand" }));
  return w;
}
let installs = 0;
function put(w: World, version: string, listed: boolean) {
  const root = join(w.dir, "plugins", `v${++installs}`), path = join(root, "node_modules", "paseo-follow-up");
  mkdirSync(path, { recursive: true });
  writeFileSync(join(root, "package-lock.json"), JSON.stringify({ packages: { "node_modules/paseo-follow-up": { version, integrity: w.installs.get(version) ?? hash(version) } } }));
  const old = w.row; w.row = { version, listed, path, status: "running" };
  if (old) rmSync(old.path.replace(/\/node_modules\/.*$/, ""), { recursive: true, force: true }); // Paseo deletes the old version
}
const setting = (w: World) => existsSync(join(w.settings, "display.json")) ? JSON.parse(readFileSync(join(w.settings, "display.json"), "utf8")).home_sort : null;
const pretendsToFail = (m: string) => new Error(`Request failed: ${m} requestType=plugin code=handler_error`);

function client(w: World) {
  const call = (name: string) => { w.before?.(name); w.calls.push(name); };
  return {
    listPlugins: async () => { w.before?.("list"); return w.row ? [{ id: "follow-up", path: w.row.path, status: w.row.status, installation: { currentRevision: w.row.version, identity: { kind: "npm", packageName: "paseo-follow-up", ...(w.row.listed ? { registry: REGISTRY } : {}) } } }] : []; },
    previewPluginUpdates: async ({ target }: { target?: { version: string } }) => {
      if (w.row!.listed && target) return [{ id: "follow-up", outcome: "error", error: "Registry updates use only the reviewed registry pin" }];
      const version = target?.version ?? w.pin;
      return [{ id: "follow-up", outcome: version === w.row!.version ? "current" : "update", proposal: { id: "follow-up", target: { kind: "npm", version, integrity: hash(version), resolved: `https://r/${version}.tgz` } } }];
    },
    applyPluginUpdates: async ([p]: [{ target: { version: string } }]) => { call(`apply ${p.target.version}`); put(w, p.target.version, w.row!.listed); return [{ outcome: "updated" }]; },
    removePlugin: async () => { call("remove"); if (!w.row) throw pretendsToFail("Plugin is not configured: follow-up"); w.row = null; rmSync(w.settings, { recursive: true, force: true }); if (w.jam) mkdirSync(join(w.settings, "display.json"), { recursive: true }); },
    installPluginSource: async ({ source }: { source: string }) => {
      call(`install ${source}`);
      if (w.row) throw pretendsToFail('Plugin ID "follow-up" is already configured; choose another ID with --id');
      if (source.startsWith("npm:")) put(w, source.split("@").pop()!, false); else put(w, w.pin, true);
    },
    close: async () => undefined,
  };
}

type Route = "npm" | "catalog" | "return";
async function run(w: World, route: Route | null, to: string, extra: Partial<watchdog.UpdateJob> = {}) {
  let now = 1_000_000;
  const job = { directory: w.dir, pluginId: "follow-up", from: w.row!.version, to, integrity: hash(to), tarball: `https://r/${to}.tgz`, clientEntry: "", daemon: {}, packageName: "paseo-follow-up", settingsRoot: join(w.dir, "plugin-settings"), npmRegistry: "https://npm.example.test/",
    ...(route ? { registry: REGISTRY, route, pin: w.pin } : {}), timing: { probationMs: 60, loadTimeoutMs: 1_000, watchEveryMs: 10, reconnectMs: 60_000 }, ...extra };
  const result = await watchdog.run(job, { connect: async () => client(w), now: () => now, npmIntegrity: async v => w.served.has(v) ? w.served.get(v)! : hash(v),
    ...(w.diskFull ? { restoreSettings: async () => { throw new Error("ENOSPC: no space left on device"); } } : {}),
    sleep: async ms => { now += ms; if (w.row && !w.silent?.()) writeFileSync(join(w.dir, "heartbeat.json"), JSON.stringify({ version: w.row.version, at: now, error: w.bad.has(w.row.version) ? "Broken on purpose." : null })); } });
  const events = readFileSync(join(w.dir, "updates.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l) as { event: string; reason?: string; stayed?: boolean; switch?: string });
  return { result, events, last: events.at(-1)! };
}
const now = (w: World) => w.row && [w.row.version, w.row.listed ? "list" : "npm"];

test("a reviewed update goes through Paseo and stays a plugin-list copy; nothing is removed", async () => {
  const w = world({ listed: true, pin: "3.1.0" });
  const r = await run(w, "catalog", "3.1.0");
  assert.deepEqual([r.result, now(w), w.calls], ["updated", ["3.1.0", "list"], ["apply 3.1.0"]]);
  assert.equal(await readCatalogHome(w.dir), null);
});

test("a list that changed since Follow-up checked installs nothing", async () => {
  const w = world({ listed: true, pin: "3.2.0" });
  const r = await run(w, "catalog", "3.1.0");
  assert.deepEqual([r.result, now(w), w.calls], ["failed", ["3.0.0", "list"], []]);
  assert.match(r.last.reason!, /different file/);
});

test("a bad reviewed version goes back to the same old file through npm, settings kept, marked as on npm for now", async () => {
  const w = world({ listed: true, pin: "3.1.0" }); w.bad.add("3.1.0");
  const r = await run(w, "catalog", "3.1.0");
  assert.deepEqual([r.result, r.last.event, now(w)], ["rolled-back", "rolled-back", ["3.0.0", "npm"]]);
  assert.deepEqual(w.calls, ["apply 3.1.0", "remove", "install npm:paseo-follow-up@3.0.0"]);
  assert.equal(setting(w), "changed-by-hand");
  const home = await readCatalogHome(w.dir);
  assert.deepEqual([home?.registry, home?.version, home?.integrity, home?.refused], [REGISTRY, "3.0.0", hash("3.0.0"), "3.1.0"]);
  assert.ok(!existsSync(join(w.dir, SWITCH_PENDING)));
});

test("npm is asked before anything is removed: another file, or no answer, leaves the new version in and says why", async () => {
  for (const [served, why] of [["sha512-other", /npm serves a different file for 3\.0\.0/], [null, /npm didn't answer for 3\.0\.0/]] as const) {
    const w = world({ listed: true, pin: "3.1.0" }); w.bad.add("3.1.0"); w.served.set("3.0.0", served);
    const r = await run(w, "catalog", "3.1.0");
    assert.deepEqual([r.last.event, r.last.stayed, now(w), w.calls], ["rollback-failed", true, ["3.1.0", "list"], ["apply 3.1.0"]]);
    assert.match(r.last.reason!, why);
  }
});

test("without the old version's hash there is no automatic way back, and the update's result says so", async () => {
  for (const bad of [false, true]) {
    const w = world({ listed: true, pin: "3.1.0" }); if (bad) w.bad.add("3.1.0");
    rmSync(join(w.row!.path, "../../package-lock.json"));
    const r = await run(w, "catalog", "3.1.0");
    assert.deepEqual([now(w), w.calls], [["3.1.0", "list"], ["apply 3.1.0"]]);
    assert.match(r.last.reason!, /no checksum for 3\.0\.0/, String(bad));
  }
});

test("never without a Follow-up: when the old version won't install, or is another file once installed, the list's comes back", async () => {
  const fails = world({ listed: true, pin: "3.1.0" }); fails.bad.add("3.1.0");
  fails.before = c => { if (c.startsWith("install npm:")) throw pretendsToFail("npm ERR! 404"); };
  const a = await run(fails, "catalog", "3.1.0");
  assert.deepEqual([now(fails), a.last.stayed, setting(fails)], [["3.1.0", "list"], true, "changed-by-hand"]);
  const other = world({ listed: true, pin: "3.1.0" }); other.bad.add("3.1.0"); other.before = c => { if (c === "remove") other.installs.set("3.0.0", "sha512-other"); };
  const b = await run(other, "catalog", "3.1.0");
  assert.deepEqual([now(other), b.last.stayed, setting(other)], [["3.1.0", "list"], true, "changed-by-hand"]);
  for (const w of [fails, other]) assert.equal(await readCatalogHome(w.dir), null, "it is a plugin-list copy again, so no mark");
});

test("the next reviewed version brings the copy back to the list, settings kept, mark gone", async () => {
  const w = world({ listed: false, pin: "3.2.0" });
  writeFileSync(join(w.dir, CATALOG_HOME), JSON.stringify({ registry: REGISTRY, version: "3.0.0", integrity: hash("3.0.0"), refused: "3.1.0", at: 1 }));
  const r = await run(w, "return", "3.2.0", { fromIntegrity: hash("3.0.0") });
  assert.deepEqual([r.result, now(w), w.calls, setting(w)], ["updated", ["3.2.0", "list"], ["remove", "install acme/follow-up"], "changed-by-hand"]);
  assert.equal(await readCatalogHome(w.dir), null);
  assert.equal(r.events[0]!.switch, "npm-to-registry");
});

test("when that one is bad too, it goes back to the same old version", async () => {
  const w = world({ listed: false, pin: "3.2.0" }); w.bad.add("3.2.0");
  const r = await run(w, "return", "3.2.0", { fromIntegrity: hash("3.0.0") });
  assert.deepEqual([r.last.event, now(w), setting(w)], ["rolled-back", ["3.0.0", "npm"], "changed-by-hand"]);
  assert.deepEqual([(await readCatalogHome(w.dir))?.version, (await readCatalogHome(w.dir))?.refused], ["3.0.0", "3.2.0"]);
});

test("a version whose install from the list failed never ran, so it isn't refused; what was refused before still is", async () => {
  const w = world({ listed: false, pin: "3.2.0" });
  writeFileSync(join(w.dir, CATALOG_HOME), JSON.stringify({ registry: REGISTRY, version: "3.0.0", integrity: hash("3.0.0"), refused: "3.1.0", at: 1 }));
  w.before = c => { if (c.startsWith("install ") && !c.startsWith("install npm:")) throw pretendsToFail("npm error ETIMEDOUT"); };
  const r = await run(w, "return", "3.2.0", { fromIntegrity: hash("3.0.0") });
  assert.deepEqual([r.result, r.last.event, now(w), setting(w)], ["failed", "failed", ["3.0.0", "npm"], "changed-by-hand"]);
  assert.match(r.last.reason!, /ETIMEDOUT/);
  assert.deepEqual([(await readCatalogHome(w.dir))?.version, (await readCatalogHome(w.dir))?.refused], ["3.0.0", "3.1.0"]);
  // The list answers again: the same version goes in.
  w.before = undefined;
  const again = await run(w, "return", "3.2.0", { fromIntegrity: hash("3.0.0") });
  assert.deepEqual([again.result, now(w), setting(w), await readCatalogHome(w.dir)], ["updated", ["3.2.0", "list"], "changed-by-hand", null]);
});

test("a wrong file from the list went in, so that version is refused", async () => {
  const w = world({ listed: false, pin: "3.2.0" }); w.installs.set("3.2.0", "sha512-other");
  const r = await run(w, "return", "3.2.0", { fromIntegrity: hash("3.0.0") });
  assert.deepEqual([r.last.event, now(w), (await readCatalogHome(w.dir))?.refused], ["rolled-back", ["3.0.0", "npm"], "3.2.0"]);
  assert.match(r.last.reason!, /different file/);
});

test("return: after Paseo was away for minutes, the new version still gets its full time to report in", async () => {
  const w = world({ listed: false, pin: "3.1.0" }); let away = 0, starting = 3;
  // Paseo comes back, and the worker needs a moment more to report in.
  w.silent = () => away > 0 || starting-- > 0;
  w.before = c => {
    if (c === "list" && away > 0) { away--; throw new Error("WebSocket closed"); }
    if (c === "install acme/follow-up" && !w.calls.includes("dropped")) { w.calls.push("dropped"); put(w, "3.1.0", true); away = 10; throw new Error("WebSocket closed"); }
  };
  const r = await run(w, "return", "3.1.0", { fromIntegrity: hash("3.0.0"), timing: { probationMs: 60, loadTimeoutMs: 5, watchEveryMs: 1, reconnectMs: 60_000 } });
  assert.deepEqual([r.result, now(w)], ["updated", ["3.1.0", "list"]], JSON.stringify(r.events));
});

for (const route of ["catalog", "return"] as const) {
  const setUp = () => { const w = world({ listed: route === "catalog", pin: "3.1.0" }); if (route === "catalog") w.bad.add("3.1.0"); return w; };
  const wanted = route === "catalog" ? ["3.0.0", "npm"] : ["3.1.0", "list"];

  test(`${route}: Paseo restarting between the remove and the install is waited out`, async () => {
    // Its connection drops with the remove done, and it's away for a while.
    for (const landed of [true, false]) {
      const w = setUp(); let away = 0;
      w.before = c => {
        if (c === "list" && away > 0) { away--; throw new Error("WebSocket closed"); }
        if (c.startsWith("install ") && !w.calls.includes("dropped")) {
          w.calls.push("dropped"); away = 5;
          if (landed) put(w, wanted[0]!, wanted[1] === "list"); // the install went through; only its answer was lost
          throw new Error("WebSocket closed");
        }
      };
      const r = await run(w, route, "3.1.0", route === "return" ? { fromIntegrity: hash("3.0.0") } : {});
      assert.deepEqual([now(w), setting(w)], [wanted, "changed-by-hand"], JSON.stringify(r.events));
      assert.equal(w.calls.filter(c => c.startsWith("install ")).length, landed ? 0 : 1, "never installed twice");
    }
  });

  test(`${route}: an installer killed between the remove and the install left everything on disk; the next start puts the settings back`, async () => {
    const w = setUp();
    let atRemove: { home: unknown; copy: boolean; pending: boolean } | null = null;
    // Everything after the remove never happens, as when the process is killed.
    let killed: () => void; const kill = new Promise<"killed">(r => { killed = () => r("killed"); });
    const c = client(w);
    const removing = { ...c, removePlugin: async () => {
      atRemove = { home: existsSync(join(w.dir, CATALOG_HOME)) ? JSON.parse(readFileSync(join(w.dir, CATALOG_HOME), "utf8")) : null, copy: existsSync(join(w.dir, SETTINGS_COPY, "display.json")), pending: existsSync(join(w.dir, SWITCH_PENDING)) };
      await c.removePlugin(); killed(); await new Promise(() => undefined);
    } };
    let t = 1_000_000;
    const job = { directory: w.dir, pluginId: "follow-up", from: "3.0.0", to: "3.1.0", integrity: hash("3.1.0"), tarball: "https://r/3.1.0.tgz", clientEntry: "", daemon: {}, packageName: "paseo-follow-up", settingsRoot: join(w.dir, "plugin-settings"), npmRegistry: "https://npm.example.test/", registry: REGISTRY, route, pin: "3.1.0", ...(route === "return" ? { fromIntegrity: hash("3.0.0") } : {}), timing: { probationMs: 60, loadTimeoutMs: 1_000, watchEveryMs: 10 } };
    const end = await Promise.race([kill, watchdog.run(job, { connect: async () => removing, now: () => t, npmIntegrity: async v => hash(v), sleep: async ms => { t += ms; writeFileSync(join(w.dir, "heartbeat.json"), JSON.stringify({ version: "3.1.0", at: t, error: "Broken on purpose." })); } })]);
    assert.equal(end, "killed");
    assert.deepEqual([w.row, setting(w)], [null, null], "Paseo removed the copy and its settings");
    assert.ok(atRemove!.copy && atRemove!.pending, "the settings were on disk before the remove");
    if (route === "catalog") assert.equal((atRemove!.home as { version: string }).version, "3.0.0", "and so was the mark");
    // Someone installs Follow-up again: its first start finds the kept settings. One saved since isn't overwritten.
    mkdirSync(w.settings, { recursive: true }); writeFileSync(join(w.settings, "questions.json"), "{}");
    assert.equal(await finishSwitch(w.dir, w.settings), true);
    assert.deepEqual([setting(w), existsSync(join(w.dir, SWITCH_PENDING))], ["changed-by-hand", false]);
    assert.equal(await finishSwitch(w.dir, w.settings), false, "once");
  });
}

test("Move to npm: the same reinstall, with no mark, and back to the list when npm's version is bad", async () => {
  const w = world({ listed: true, pin: "3.0.0" });
  const r = await run(w, "npm", "3.4.0");
  assert.deepEqual([r.result, now(w), setting(w), await readCatalogHome(w.dir)], ["updated", ["3.4.0", "npm"], "changed-by-hand", null]);
  assert.match(r.last.reason!, /now installed from npm/i);
  const b = world({ listed: true, pin: "3.0.0" }); b.bad.add("3.4.0");
  await run(b, "npm", "3.4.0");
  assert.deepEqual([now(b), setting(b), await readCatalogHome(b.dir)], [["3.0.0", "list"], "changed-by-hand", null]);
  const c = world({ listed: true, pin: "3.0.0" });
  c.before = call => { if (call.startsWith("install npm:")) throw pretendsToFail("npm ERR! 404"); };
  const failed = await run(c, "npm", "3.4.0");
  assert.deepEqual([failed.result, now(c), setting(c)], ["failed", ["3.0.0", "list"], "changed-by-hand"]);
  // The list moved on meanwhile: the old version comes from npm, never the newer one unasked.
  const d = world({ listed: true, pin: "3.1.0" }); d.bad.add("3.4.0");
  await run(d, "npm", "3.4.0");
  assert.deepEqual([now(d), (await readCatalogHome(d.dir))?.version], [["3.0.0", "npm"], "3.0.0"]);
});

test("Move to npm: a list that moved on during the watch doesn't pass for the old version", async () => {
  const setup = () => {
    const w = world({ listed: true, pin: "3.0.0" }); w.bad.add("3.4.0");
    // Reviewed after Move to npm was pressed: the job still says the list has 3.0.0.
    w.before = c => { if (c === "install npm:paseo-follow-up@3.4.0") w.pin = "3.1.0"; };
    return w;
  };
  const w = setup(), r = await run(w, "npm", "3.4.0");
  assert.deepEqual([r.last.event, now(w), setting(w)], ["rolled-back", ["3.0.0", "npm"], "changed-by-hand"]);
  assert.deepEqual([(await readCatalogHome(w.dir))?.version, (await readCatalogHome(w.dir))?.refused], ["3.0.0", null], "it still belongs to the list");
  // npm can't give the old file either: the list's version stays in, and the result doesn't say it went back.
  const none = setup(); none.served.set("3.0.0", null);
  const n = await run(none, "npm", "3.4.0");
  assert.deepEqual([n.last.event, now(none), setting(none)], ["rollback-failed", ["3.1.0", "list"], "changed-by-hand"]);
  assert.match(n.last.reason!, /npm didn't answer for 3\.0\.0/);
  // What the list installed is kept, not removed and installed once more: that could fail.
  assert.deepEqual(none.calls.slice(-2), ["remove", "install acme/follow-up"]);
  assert.equal(none.calls.filter(c => c === "install acme/follow-up").length, 1);
});

test("settings that can't be put back never leave Paseo without Follow-up; its next start puts them back", async () => {
  const runs: [Route, string, boolean, [string, string]][] = [["npm", "3.4.0", false, ["3.4.0", "npm"]], ["npm", "3.4.0", true, ["3.0.0", "list"]], ["return", "3.2.0", false, ["3.2.0", "list"]], ["catalog", "3.1.0", true, ["3.0.0", "npm"]]];
  for (const [route, to, bad, after] of runs) {
    const w = world({ listed: route !== "return", pin: route === "npm" ? "3.0.0" : to }); w.diskFull = true; if (bad) w.bad.add(to);
    const r = await run(w, route, to, route === "return" ? { fromIntegrity: hash("3.0.0") } : {});
    if (!bad) assert.match(r.last.reason!, /settings aren't back yet/, "the result doesn't say they were kept");
    assert.deepEqual([now(w), setting(w)], [after, null], `${route} ${bad}`);
    assert.equal(await finishSwitch(w.dir, w.settings), true, `${route} ${bad}: still marked for the next start`);
    assert.equal(setting(w), "changed-by-hand");
  }
});

test("settings that went back only in part are put back whole at the next start, and the kept copy isn't overwritten", async () => {
  for (const bad of [false, true]) {
    const w = world({ listed: true, pin: "3.0.0" }); if (bad) w.bad.add("3.4.0");
    // The first copy back stops halfway: a folder where display.json goes makes it fail after other files went in.
    writeFileSync(join(w.settings, "a-first.json"), "{}");
    w.before = c => { if (c === "remove") w.jam = true; else if (c.startsWith("install ")) w.jam = false; };
    // Until its next start the new version runs without its settings and saves one of its own.
    w.silent = () => { if (!w.jam && w.row?.version === "3.4.0" && !existsSync(w.settings)) { mkdirSync(w.settings, { recursive: true }); writeFileSync(join(w.settings, "own.json"), "{}"); } return false; };
    await run(w, "npm", "3.4.0");
    assert.equal(now(w)![0], bad ? "3.0.0" : "3.4.0");
    await finishSwitch(w.dir, w.settings);
    assert.equal(setting(w), "changed-by-hand", String(bad));
  }
});

test("an npm install updates and rolls back in place, as before: no remove, no mark", async () => {
  const w = world({ listed: false, pin: "9.9.9" }); w.bad.add("3.1.0");
  const r = await run(w, null, "3.1.0");
  assert.deepEqual([r.last.event, now(w), w.calls, await readCatalogHome(w.dir)], ["rolled-back", ["3.0.0", "npm"], ["apply 3.1.0", "apply 3.0.0"], null]);
});

test("the installer and the worker name the same files", () => {
  assert.deepEqual([watchdog.CATALOG_HOME, watchdog.SETTINGS_COPY, watchdog.SWITCH_PENDING], [CATALOG_HOME, SETTINGS_COPY, SWITCH_PENDING]);
});
