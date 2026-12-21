// an-archive-hides-the-row-at-once (invariant 1139). 2026-12-21, the developer: "When archiving a workspace, it takes
// a while to disappear from the workspace list, make it instant and optimistic". Root cause: nothing on the client hid
// the workspace. Follow-up's own Archive (the row menu) waited for Paseo's whole archive; the row left only when the
// worker's list marked it archived or Paseo's descriptor said `archivingAt`, which Paseo sends only after its checks.
// Paseo's own Archive hides the row from its client state on the click, but Follow-up read that state once, at open,
// and ignored it after. Now both put the workspace in client/pending-removals.ts at once, and Home's model reads its
// inputs through `withoutArchiving` (Home, the sidebar view, Catch up and every count share that one model).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ARCHIVED, archivingIds, settledArchives, withoutArchiving } from "../shared/optimistic-removals";
import { buildHome } from "../shared/home";
import type { InboxRow } from "../shared/inbox";
import type { Workspace } from "../shared/model";
import { clock, workspace } from "./fixtures";
import { act, create, createElement } from "./support/render";

const removals = await import("../client/pending-removals");
const { useRowMenu } = await import("../client/row-actions");
const { createPaseoWorkspaces } = await import("../client/home-data");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { testQueryClient } = await import("./support/query-client");
const { paseoHost } = await import("./support/native/plugin-client.mjs" as string) as { paseoHost: { set: (api: unknown) => void } };

const iso = (t = clock) => new Date(t).toISOString();
const clear = () => removals.settleRemovals(Object.keys(removals.pendingRemovals()));
const archiving = (id: string) => archivingIds(removals.pendingRemovals()).has(id);
const entry = (id: string) => removals.pendingRemovals()[removals.removalStoreKey(id, ARCHIVED)];
const row = (w: Workspace): InboxRow => ({ agentId: w.mainAgentId, workspaceId: w.id, title: "Main", workspaceTitle: w.title, multiRoot: false, status: "idle", delegatedFrom: null, resumesAt: null,
  lastActivityAt: iso(), needs: null, snooze: null, signedOffAt: null, undoable: false, seq: 1, muteTurn: false, enable_finish_flags: true } as InboxRow);
// Fictional: acme's lantern and orchard workspaces, both followed, plus one Paseo lists that Follow-up doesn't follow.
const lantern = workspace({ id: "ws-lantern", title: "Lantern glow", mainAgentId: "agent-lantern" } as never);
const orchard = workspace({ id: "ws-orchard", title: "Orchard paths", mainAgentId: "agent-orchard" } as never);
const paseo = [lantern, orchard, { id: "ws-meadow", title: "Meadow lights" }].map(w => ({ id: w.id, name: w.title, project: null, activityAt: iso() }));
const lists = { rows: [row(lantern), row(orchard)], tracked: [lantern, orchard], paseo };
const ids = (m: ReturnType<typeof buildHome>) => new Set(m.groups.flatMap(g => g.items).map(i => i.workspaceId));

test("withoutArchiving: the workspace leaves every input of Home's model, and nothing else changes", () => {
  assert.equal(withoutArchiving(lists, new Set()), lists, "no archive: the same object");
  for (const id of ["ws-lantern", "ws-meadow"]) {
    const out = withoutArchiving(lists, new Set([id]));
    const model = buildHome({ ...out, now: clock });
    assert.ok(!ids(model).has(id), `${id}: no row`);
    assert.deepEqual([...ids(model)].sort(), [...ids(buildHome({ ...lists, now: clock }))].filter(x => x !== id).sort(), `${id}: every other row stays`);
  }
  const both = withoutArchiving(lists, new Set(["ws-orchard"]));
  assert.ok(both.rows.every(r => r.workspaceId !== "ws-orchard") && both.tracked.every(w => w.id !== "ws-orchard") && both.paseo.every(w => w.id !== "ws-orchard"), "its agents' rows, its record and Paseo's row");
});

test("an archive entry is never read as a removed item inside the workspace", async () => {
  const { withPendingRemovals, settledRemovals } = await import("../shared/optimistic-removals");
  const pending = { [`${lantern.id}/${ARCHIVED}`]: { at: clock } };
  assert.equal(withPendingRemovals(lantern, pending, clock), lantern);
  assert.deepEqual(settledRemovals(lantern, pending, clock), [], "the live store never settles it as an item");
  assert.deepEqual([...archivingIds(pending)], [lantern.id]);
  assert.deepEqual([...archivingIds({ [`${lantern.id}/${ARCHIVED}`]: { at: clock, restore: {} } })], [], "an Undo entry hides nothing");
});

test("settledArchives: only a confirmed archive both copies dropped", () => {
  const k = `${lantern.id}/${ARCHIVED}`;
  const none = { get: () => undefined }, listed = { get: () => ({}) };
  assert.deepEqual(settledArchives({ [k]: { at: clock } }, [], none), [], "Paseo hasn't confirmed");
  assert.deepEqual(settledArchives({ [k]: { at: clock, confirmed: true } }, [lantern], none), [], "Follow-up's list still has it");
  assert.deepEqual(settledArchives({ [k]: { at: clock, confirmed: true } }, [], listed), [], "Paseo's list still has it");
  assert.deepEqual(settledArchives({ [k]: { at: clock, confirmed: true } }, [{ id: lantern.id, archived: true }], none), [k]);
});

/** The row menu over a fake host whose archive answers when the test says. */
async function rowMenuWith() {
  let answer!: (r: { error: string | null; canceled?: boolean }) => void;
  const asked: string[] = [];
  paseoHost.set({ workspaces: { archive: (id: string) => { asked.push(id); return new Promise(r => { answer = r; }); } } });
  const sources = { inbox: { rows: () => [], refresh: () => undefined }, live: { get: () => undefined, refresh: () => undefined }, paseo: { get: () => undefined }, extras: { view: () => ({}) } };
  let menu!: ReturnType<typeof useRowMenu>;
  function Probe() { menu = useRowMenu({ sources: sources as never, openFull: () => undefined, openQuestion: () => undefined, overseerOn: false }); return null; }
  let r!: { unmount(): void };
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(Probe, {}))) as never; });
  const s = { key: "ws:ws-lantern", agentId: null, workspaceId: "ws-lantern", title: "Lantern glow", agent: null, readyToArchive: false } as never;
  return { pick: () => menu.pick(s, { key: "archive", action: "archive", label: "Archive workspace…" } as never), answer: (x: Parameters<typeof answer>[0]) => answer(x), asked, end: () => { r.unmount(); paseoHost.set({}); } };
}
const tick = () => new Promise(r => setImmediate(r));

test("Follow-up's Archive hides the workspace on the click, before Paseo answers", async () => {
  clear();
  const m = await rowMenuWith();
  try {
    m.pick(); await tick();
    assert.deepEqual(m.asked, ["ws-lantern"], "Paseo's archive was asked");
    assert.ok(archiving("ws-lantern"), "hidden while Paseo works");
    m.answer({ error: null }); await tick(); await tick();
    assert.ok(archiving("ws-lantern") && entry("ws-lantern")?.confirmed, "archived: hidden until both copies drop it");
  } finally { m.end(); clear(); }
});

test("a refused archive brings the row back; Paseo's Undo keeps it", async () => {
  for (const reply of [{ error: "Worktree teardown failed" }, { error: null, canceled: true }]) {
    clear();
    const m = await rowMenuWith();
    try {
      m.pick(); await tick();
      assert.ok(archiving("ws-lantern"), "hidden on the click");
      m.answer(reply); await tick(); await tick();
      assert.ok(!archiving("ws-lantern"), `${reply.canceled ? "undone" : "refused"}: the row is back`);
    } finally { m.end(); clear(); }
  }
});

/** Paseo's workspace list over a subscription the test drives. */
function paseoList() {
  let push!: (u: unknown) => void;
  const client = { paseo: { workspaces: {
    subscribe: (f: (u: unknown) => void) => { push = f; return () => undefined; },
    list: async () => ({ entries: [{ id: "ws-lantern", title: "Lantern glow" }, { id: "ws-orchard", title: "Orchard paths" }], pageInfo: { nextCursor: null }, subscription: { release: async () => undefined } }),
    ref: () => ({ refresh: async () => null }),
  } } };
  const list = createPaseoWorkspaces(client as never);
  return { list, push: (u: unknown) => push(u) };
}

test("Paseo's own Archive: its client state dropping the row hides the workspace at once; Undo brings it back", async () => {
  clear();
  const { list } = paseoList();
  try {
    await tick(); await tick();
    list.watchHost(["ws-lantern", "ws-orchard"]);
    assert.ok(!archiving("ws-lantern"));
    list.watchHost(["ws-orchard"]);
    assert.ok(archiving("ws-lantern"), "Paseo hid it on the click: hidden here too");
    list.watchHost(["ws-lantern", "ws-orchard"]);
    assert.ok(!archiving("ws-lantern"), "Undo (or a refusal) puts it back in Paseo's state: back here");
    list.watchHost(["ws-orchard"]); list.watchHost([]);
    assert.ok(archiving("ws-lantern") && !archiving("ws-orchard"), "an empty list is a reconnect, never an archive");
  } finally { await list.stop(); clear(); }
});

test("Paseo's descriptor: archivingAt hides it wherever the archive came from; a later one without it shows it again; remove confirms", async () => {
  clear();
  const { list, push } = paseoList();
  try {
    await tick(); await tick();
    push({ kind: "upsert", workspace: { id: "ws-lantern", title: "Lantern glow" } });
    assert.ok(!archiving("ws-lantern"), "a plain update never shows or hides anything");
    push({ kind: "upsert", workspace: { id: "ws-lantern", title: "Lantern glow", archivingAt: iso() } });
    assert.ok(archiving("ws-lantern"), "an archive started (an agent, another client, auto-archive)");
    push({ kind: "upsert", workspace: { id: "ws-lantern", title: "Lantern glow", archivingAt: null } });
    assert.ok(!archiving("ws-lantern"), "canceled: back");
    push({ kind: "upsert", workspace: { id: "ws-lantern", title: "Lantern glow", archivingAt: iso() } });
    push({ kind: "remove", id: "ws-lantern" });
    assert.ok(archiving("ws-lantern") && entry("ws-lantern")?.confirmed, "archived: confirmed, hidden until Follow-up's list drops it too");
  } finally { await list.stop(); clear(); }
});

test("a descriptor sent before the developer's own Archive reached Paseo never shows the row again", async () => {
  clear();
  const { list, push } = paseoList();
  try {
    await tick(); await tick();
    removals.hideNow("ws-orchard", ARCHIVED);
    push({ kind: "upsert", workspace: { id: "ws-orchard", title: "Orchard paths" } });
    assert.ok(archiving("ws-orchard"));
  } finally { await list.stop(); clear(); }
});

test("invariant an-archive-hides-the-row-at-once: Home's one model reads its inputs through withoutArchiving", async () => {
  const src = await readFile(join(import.meta.dirname, "..", "client", "home-data.ts"), "utf8");
  const model = src.slice(src.indexOf("export function useHomeModel"), src.indexOf("export function useHomeCounts"));
  assert.match(model, /= withoutArchiving\(\{ rows: inbox\.rows\(\), tracked: live\.all\(\), paseo: paseo\.all\(\) \}, archived\);\s*return buildHome\(\{ rows, tracked, paseo: workspaces,/, "the model's three lists go through the overlay");
  assert.equal([...src.matchAll(/buildHome\(/g)].length, 1, "one model build in the client");
});
