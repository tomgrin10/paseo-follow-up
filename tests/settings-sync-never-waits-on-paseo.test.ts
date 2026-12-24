import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hashValue, planCatchUp, type SyncView } from "../shared/settings-sync";
import { fakeServer, hangingHost, HUNG_TOOLS, settleTime, type Registered } from "./support/hanging-host";
import { tempDir, trackPersistence } from "./support/store-temp-dir";

/**
 * settings-sync-never-waits-on-paseo. The per-project settings are kept by repository, so the sync needs Paseo's project
 * list. It used to wait for it before every reply, and a list it couldn't read counted as "no projects": each project's
 * setting then read as unset, stamped as changed now, and the app cleared it on the other hosts.
 */
const NOW = Date.parse("2026-12-15T09:00:00.000Z");
const TRACKING = "state.projectDefaults:example/app"; const BASE = "dispatch.bases:example/app";

test("both settings sync RPCs answer while Paseo accepts the connection and never answers", { timeout: 60_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  // Only Paseo hangs here: the outside CLIs fail at once instead of holding start-up for their time limits.
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  let asked = 0;
  class DaemonClient {
    constructor() {
      const known: Record<string, unknown> = { connectionState: { status: "connected" }, connect: async () => {}, close: async () => {}, getLastServerInfoMessage: () => ({ version: "0.22.4", features: {} }) };
      return new Proxy(known, { get: (of, key) => key === "then" || typeof key === "symbol" ? undefined : key in of ? of[key] : () => { asked++; return new Promise(() => {}); } }) as never;
    }
  }
  const g = globalThis as { require?: NodeJS.Require }; const load = g.require!;
  g.require = Object.assign((id: string) => id === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : load(id), load); t.after(() => { g.require = load; });
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(); const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const call = async (name: string, input: unknown) => { const rpc = handlers.get(name) as Registered; return rpc.run(await rpc.input.parseAsync(input), { paseo: {} }); };
  await call("follow.get", { workspaceId: "ws-none" }); // answers once start-up is over
  let view: SyncView | undefined; let written: string[] | undefined;
  const read = await settleTime(async () => { view = await call("follow.settings-sync", {}) as SyncView; }, 5_000);
  assert.ok(read.ms !== null && !read.error, `follow.settings-sync: ${read.error ?? "no answer in 5 s"}`);
  const applied = await settleTime(async () => { ({ written } = await call("follow.settings-sync-apply", { fields: { "state.maxAutoSends": { value: 2, at: NOW, host: "srv-lap" }, [TRACKING]: { value: true, at: NOW, host: "srv-lap" } } }) as { written: string[] }); }, 5_000);
  assert.ok(applied.ms !== null && !applied.error, `follow.settings-sync-apply: ${applied.error ?? "no answer in 5 s"}`);
  assert.ok(asked > 0, "Paseo was asked and never answered");
  assert.deepEqual(written, ["state.maxAutoSends"], "a project's setting waits until its project is known");
  assert.ok(!view!.families.includes("state.projectDefaults") && !view!.families.includes("dispatch.bases") && !view!.families.includes("dispatch.rules") && view!.families.includes("state.maxAutoSends"));
});

type Repos = { repoOf: Map<string, string>; idsOf: Map<string, string[]> } | null;
const projects = (...list: [string, string][]): Repos => ({ repoOf: new Map(list), idsOf: new Map(list.map(([id, repo]) => [repo, [id]])) });
const APP: [string, string] = ["project-1", "example/app"]; const LIB: [string, string] = ["project-2", "example/lib"];
const RULE = "dispatch.rules:ACME"; const KEYS = [TRACKING, BASE, RULE];
type Stored = { tracking?: Record<string, boolean>; bases?: Record<string, string>; rules?: Record<string, string> };
/** A host's real SettingsSync over stores in memory. `at.repos`: what is known of its projects; `file`: a settings-sync.json it starts from. */
async function machine(t: { after(fn: () => void): void }, id: string, clock: { now: number }, repos: Repos, stored: Stored = {}, file?: unknown) {
  const { SettingsSync, followAdapter, dispatchAdapter } = await import("../server/settings-sync");
  const directory = await tempDir(t, "fu-settings-projects-");
  if (file) await writeFile(join(directory, "settings-sync.json"), JSON.stringify(file));
  const at = { repos }; const state: Record<string, any> = { maxAutoSends: 3, projectDefaults: { ...stored.tracking } };
  const dispatch = { actions: null as unknown, noTeam: "last", rules: { ...stored.rules }, bases: { ...stored.bases } };
  const make = () => trackPersistence(directory, new SettingsSync({ directory, here: () => id, tracked: async () => 1, now: () => clock.now, adapters: [
    followAdapter({ snapshot: async () => state, mutate: async fn => { fn(state); } }, () => at.repos),
    dispatchAdapter({ read: async () => dispatch, mutate: async fn => { fn(dispatch); } }, () => at.repos),
  ] }));
  const m = { id, at, state, dispatch, sync: make(), restart: async () => { await m.sync.flush(); m.sync = make(); }, has: () => [Object.values(state.projectDefaults), Object.values(dispatch.bases), Object.keys(dispatch.rules)] };
  return m;
}
type Machine = Awaited<ReturnType<typeof machine>>;
/** What the app does when it sees both hosts: each view, the plan, each host's writes; twice, so what they cause shows too. */
async function meet(...hosts: Machine[]) {
  for (let round = 0; round < 2; round++) {
    const copies = await Promise.all(hosts.map(async h => ({ hostId: h.id, label: h.id, view: await h.sync.view() })));
    for (const [hostId, writes] of planCatchUp(copies).writes) await hosts.find(h => h.id === hostId)!.sync.apply(writes);
  }
}
const ALL: Stored = { tracking: { "project-1": true }, bases: { "project-1": "develop" }, rules: { ACME: "project-1" } };
/** Two hosts with the same three settings, whose projects have different ids; the first also has a second project. */
async function pair(t: { after(fn: () => void): void }) {
  const clock = { now: NOW };
  const dev = await machine(t, "srv-dev", clock, projects(APP, LIB), { tracking: { "project-1": true, "project-2": true }, bases: ALL.bases, rules: ALL.rules });
  const lap = await machine(t, "srv-lap", clock, projects(["project-9", "example/app"]), { tracking: { "project-9": true }, bases: { "project-9": "develop" }, rules: { ACME: "project-9" } });
  await meet(dev, lap); clock.now += 60_000;
  return { clock, dev, lap };
}
const KEPT = [[true], ["develop"], ["ACME"]];

for (const [what, repos] of [["the list can't be read", null], ["the project left Paseo's list, or its repository can't be read", projects(LIB)]] as const) for (const restarted of [false, true]) {
  test(`${what}${restarted ? ", after a restart" : ""}: the other host keeps tracking, base branch and team rule`, async t => {
    const { clock, dev, lap } = await pair(t);
    if (restarted) await dev.restart();
    dev.at.repos = repos; await meet(dev, lap);
    assert.deepEqual(lap.has(), KEPT, "the other host"); assert.deepEqual(dev.dispatch, { actions: null, noTeam: "last", rules: ALL.rules, bases: ALL.bases }, "stored here as before");
    // A change on the other host while this one can't tell its project comes over once it can, and isn't undone before.
    lap.dispatch.bases["project-9"] = "main"; clock.now += 60_000; await meet(dev, lap); assert.equal(lap.dispatch.bases["project-9"], "main");
    dev.at.repos = projects(APP, LIB); clock.now += 60_000; await meet(dev, lap);
    assert.deepEqual([dev.dispatch.bases["project-1"], lap.dispatch.bases["project-9"]], ["main", "main"]);
  });
}

test("a setting that was really cleared reaches the other host, also while another stored project has no repository", async t => {
  for (const unmatched of [false, true]) {
    const { dev, lap } = await pair(t);
    if (unmatched) { dev.state.projectDefaults["project-lost"] = true; dev.dispatch.bases["project-lost"] = "develop"; dev.dispatch.rules.LOST = "project-lost"; }
    delete dev.state.projectDefaults["project-1"]; delete dev.dispatch.bases["project-1"]; delete dev.dispatch.rules.ACME;
    await meet(dev, lap); assert.deepEqual(lap.has(), [[], [], []], `another project unmatched: ${unmatched}`);
  }
});

test("a value the app wrote here and someone cleared before the next look is a real clear too", async t => {
  const { clock, dev, lap } = await pair(t); dev.state.projectDefaults["project-lost"] = true;
  delete dev.dispatch.bases["project-1"]; await meet(dev, lap); clock.now += 60_000;
  await dev.sync.apply({ [BASE]: { value: "main", at: clock.now, host: "srv-lap" } }); dev.dispatch.bases["project-lost"] = "develop";
  delete dev.dispatch.bases["project-1"]; clock.now += 60_000;
  const { fields } = await dev.sync.view(); assert.deepEqual(fields[BASE], { value: null, at: clock.now, host: "srv-dev", unset: true });
});

test("a project first known later, or stored under another repository, never beats another host's change", async t => {
  const clock = { now: NOW }; const dev = await machine(t, "srv-dev", clock, projects(LIB), ALL); await dev.sync.view();
  await dev.restart(); clock.now += 60_000; dev.at.repos = projects(APP, LIB);
  let view = await dev.sync.view(); for (const key of KEYS) assert.equal(view.fields[key]?.at, 0, key);
  clock.now += 60_000; dev.state.projectDefaults = { "project-1": false };
  assert.deepEqual((await dev.sync.view()).fields[TRACKING], { value: false, at: clock.now, host: "srv-dev" }, "a change after that is one");
  dev.at.repos = projects(["project-1", "example/renamed"]); clock.now += 60_000; view = await dev.sync.view();
  assert.ok(!(TRACKING in view.fields) && !(BASE in view.fields), "the old repository's settings aren't cleared");
  assert.equal(view.fields["state.projectDefaults:example/renamed"]?.at, 0);
});

test("projects not known at all are left out of what the host offers, and a write to one is refused", async t => {
  const { clock, dev } = await pair(t); dev.at.repos = null;
  const view = await dev.sync.view(); for (const key of KEYS) assert.equal(view.fields[key], undefined);
  assert.deepEqual(view.families.filter(f => /projectDefaults|bases|rules/.test(f)), []); assert.equal(view.fields["state.maxAutoSends"]!.value, 3);
  assert.deepEqual(await dev.sync.apply({ [TRACKING]: { value: null, at: clock.now, host: "srv-lap" }, [BASE]: { value: "main", at: clock.now, host: "srv-lap" } }), []);
  assert.deepEqual([dev.state.projectDefaults["project-1"], dev.dispatch.bases], [true, { "project-1": "develop" }]);
});

// ---------- after the update: what an older version already cleared ----------

const CLEARED_AT = NOW + 60_000;
/** The settings-sync.json both hosts have after the older version took an unread list for "no projects" and the app copied that. */
const clearedFile = () => ({ version: 1, baselined: true, choice: null, summary: null, fields: {
  "state.maxAutoSends": { h: hashValue(3), at: 0, host: null }, ...Object.fromEntries(KEYS.map(k => [k, { h: hashValue(null), at: CLEARED_AT, host: "srv-dev" }])) } });
async function cleared(t: { after(fn: () => void): void }, repos: Repos) {
  const clock = { now: CLEARED_AT + 3_600_000 };
  return { clock, dev: await machine(t, "srv-dev", clock, repos, ALL, clearedFile()), lap: await machine(t, "srv-lap", clock, projects(["project-9", "example/app"]), {}, clearedFile()) };
}

test("the update itself, with a project that can't be told from the start: the other host keeps all three", async t => {
  // An older version's file: the values with when they changed, and nothing about projects.
  const file = { ...clearedFile(), fields: { [TRACKING]: { h: hashValue(true), at: NOW, host: "srv-dev" }, [BASE]: { h: hashValue("develop"), at: NOW, host: "srv-dev" }, [RULE]: { h: hashValue("example/app"), at: NOW, host: "srv-dev" } } };
  const clock = { now: CLEARED_AT }; const dev = await machine(t, "srv-dev", clock, projects(LIB), ALL, file);
  const lap = await machine(t, "srv-lap", clock, projects(["project-9", "example/app"]), { tracking: { "project-9": true }, bases: { "project-9": "develop" }, rules: { ACME: "project-9" } }, file);
  await meet(dev, lap); clock.now += 60_000; await meet(dev, lap); assert.deepEqual(lap.has(), KEPT);
  const { fields } = await dev.sync.view(); for (const key of KEYS) assert.ok(!(key in fields), `${key} is neither a value nor a clear`);
  await dev.restart(); dev.at.repos = projects(APP, LIB); clock.now += 60_000;
  assert.deepEqual((await dev.sync.view()).fields[BASE], { value: "develop", at: NOW, host: "srv-dev" }, "as before once it can be told");
});

test("settings an older version cleared come back once the host that still stores them can tell their project", async t => {
  const { clock, dev, lap } = await cleared(t, null);
  await meet(dev, lap); assert.deepEqual(lap.has(), [[], [], []], "not while its projects are unknown");
  dev.at.repos = projects(LIB); clock.now += 60_000; await meet(dev, lap); assert.deepEqual(lap.has(), [[], [], []], "nor while this one is");
  await dev.restart(); dev.at.repos = projects(APP, LIB); clock.now += 60_000; await meet(dev, lap);
  assert.deepEqual(lap.has(), KEPT); assert.deepEqual(dev.has(), KEPT);
});

test("a value set again on the other host since then wins over the old one that comes back", async t => {
  const { clock, dev, lap } = await cleared(t, projects(APP));
  await lap.sync.view(); lap.dispatch.bases["project-9"] = "main"; clock.now += 60_000; await lap.sync.view(); clock.now += 60_000;
  await meet(dev, lap);
  assert.deepEqual([dev.dispatch.bases["project-1"], lap.dispatch.bases["project-9"]], ["main", "main"], "set again there");
  assert.deepEqual([lap.has()[0], lap.has()[2]], [[true], ["ACME"]], "the two nobody set again come back");
});

test("a project read that never ends doesn't stop later ones, and a late answer changes nothing", async () => {
  const { KnownProjects, PROJECT_REPOS_MS } = await import("../server/settings-sync");
  const settle = () => new Promise(r => setImmediate(r)); let now = NOW, changed = 0; const answers: ((list: { id: string; repo: string | null }[]) => void)[] = [];
  const known = new KnownProjects({ read: () => new Promise(done => { answers.push(done); }), changed: () => { changed++; }, now: () => now });
  assert.equal(known.get(), null); known.get(); assert.equal(answers.length, 1, "one reading at a time");
  now += PROJECT_REPOS_MS; assert.equal(known.get(), null); assert.equal(answers.length, 2, "the first never ended");
  answers[1]!([{ id: "project-1", repo: "Example/App" }]); await settle(); assert.deepEqual(known.get(), projects(APP)); assert.equal(changed, 1);
  answers[0]!([]); await settle(); assert.deepEqual(known.get(), projects(APP), "the late one"); assert.equal(changed, 1);
});
