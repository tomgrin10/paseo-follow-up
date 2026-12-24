import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { planCatchUp, type SyncView } from "../shared/settings-sync";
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
const PROJECTS: Repos = { repoOf: new Map([["project-1", "example/app"]]), idsOf: new Map([["example/app", ["project-1"]]]) };
/** A host whose per-project settings are saved already; `repos` is what is known of Paseo's projects. */
async function host(t: { after(fn: () => void): void }, id: string, at: { repos: Repos }) {
  const { SettingsSync, followAdapter, dispatchAdapter } = await import("../server/settings-sync");
  const directory = await tempDir(t, "fu-settings-unknown-");
  const state: Record<string, any> = { maxAutoSends: 3, projectDefaults: { "project-1": true } };
  const dispatch = { actions: null, noTeam: "last", rules: { ACME: "project-1" } as Record<string, string>, bases: { "project-1": "develop" } as Record<string, string> };
  const clock = { now: NOW };
  const make = () => trackPersistence(directory, new SettingsSync({ directory, here: () => id, tracked: async () => 1, now: () => clock.now, adapters: [
    followAdapter({ snapshot: async () => state, mutate: async fn => { fn(state); } }, () => at.repos),
    dispatchAdapter({ read: async () => dispatch, mutate: async fn => { fn(dispatch); } }, () => at.repos),
  ] }));
  return { state, dispatch, clock, make, sync: make() };
}

test("projects not known yet leave their settings out: nothing is stamped, cleared or written, here or on another host", async t => {
  const at = { repos: PROJECTS as Repos }; const here = await host(t, "srv-dev", at);
  const known = await here.sync.view(); assert.equal(known.fields[TRACKING]!.value, true); await here.sync.flush();
  // The worker starts again, and Paseo doesn't say which projects there are.
  at.repos = null; here.clock.now += 60_000; const again = here.make();
  assert.equal(await again.observe(), false, "unknown is not a change");
  const view = await again.view();
  assert.equal(view.fields[TRACKING], undefined); assert.equal(view.fields[BASE], undefined); assert.equal(view.fields["state.maxAutoSends"]!.value, 3);
  assert.deepEqual([...planCatchUp([{ hostId: "srv-dev", label: "dev-box", view }, { hostId: "srv-lap", label: "laptop", view: known }]).writes], [], "neither host is written");
  assert.deepEqual(await again.apply({ [TRACKING]: { value: null, at: here.clock.now, host: "srv-lap" }, [BASE]: { value: "main", at: here.clock.now, host: "srv-lap" } }), []);
  assert.deepEqual([here.state.projectDefaults, here.dispatch.bases], [{ "project-1": true }, { "project-1": "develop" }]);
  at.repos = PROJECTS; assert.deepEqual((await again.view()).fields, known.fields, "known again: the same values and stamps");
});

test("projects first known after the first observation count as saved before stamps, so they never beat another host's change", async t => {
  const at = { repos: null as Repos }; const here = await host(t, "srv-dev", at);
  await here.sync.view(); await here.sync.flush();
  here.clock.now += 60_000; at.repos = PROJECTS; const again = here.make(); // a restart in between changes nothing
  const { fields } = await again.view();
  for (const key of [TRACKING, BASE, "dispatch.rules:ACME"]) assert.equal(fields[key]?.at, 0, key);
  here.clock.now += 60_000; here.state.projectDefaults = { "project-1": false };
  assert.deepEqual((await again.view()).fields[TRACKING], { value: false, at: here.clock.now, host: "srv-dev" }, "a change after that is one");
});
