// a-big-list-is-kept-too: a list too long for localStorage is kept in IndexedDB, and the next client's feed asks only
// for what changed since it. Without IndexedDB, or when it fails, nothing is kept there and nothing waits.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { diffEntry, listEntry, type ListWorkspace } from "../shared/list";
import { isLargeMark, LAST_KNOWN_MAX_CHARS, LAST_KNOWN_PREFIX, LARGE_KEEP_MS, LARGE_WAIT_MS } from "../shared/last-known";
import { workspace } from "./fixtures";
import { bundleStores, fakeHost, settle } from "./client-stores";

const NOW = Date.parse("2026-12-16T09:00:00Z");
const KEY = `${LAST_KNOWN_PREFIX}workspaces`;
const ws = (id: string, title: string) => listEntry(workspace({ id, title, prs: [] }));
/** Neighbours, enough of them that the list is past localStorage's cap. */
const one = JSON.stringify(ws("n0", "Kiln schedule")).length;
const BIG = Array.from({ length: Math.ceil(LAST_KNOWN_MAX_CHARS / one) + 1 }, (_, i) => ws(`n${i}`, "Kiln schedule"));

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); }, clear: () => m.clear() };
}

/** IndexedDB as the client uses it: one table, answers a microtask later. `mode` makes it fail, never answer, or answer once let go (`held`). */
function memoryIdb() {
  const rows = new Map<string, string>(); const seen = { puts: 0, mode: "ok" as "ok" | "full" | "stuck" | "blocked" | "held", held: [] as (() => void)[] };
  const later = (run: () => void) => { queueMicrotask(() => { if (seen.mode === "held") seen.held.push(run); else if (seen.mode !== "stuck") run(); }); };
  const db = {
    createObjectStore: () => undefined, close: () => undefined, onversionchange: null as (() => void) | null, onclose: null as (() => void) | null,
    transaction: () => {
      const t = { oncomplete: null as (() => void) | null, onabort: null as (() => void) | null, onerror: null, objectStore: () => ({
        get: (k: string) => done(() => rows.get(k)), getAllKeys: () => done(() => [...rows.keys()]),
        put: (v: string, k: string) => { seen.puts++; if (seen.mode === "full") { later(() => t.onabort?.()); return { result: undefined }; } return done(() => { rows.set(k, v); }); },
        delete: (k: string) => done(() => { rows.delete(k); }),
      }) };
      const done = (work: () => unknown) => { const ask = { result: undefined as unknown }; later(() => { ask.result = work(); t.oncomplete?.(); }); return ask; };
      return t;
    },
  };
  return { rows, seen, close: () => db.onclose?.(), factory: { open: () => { const ask = { result: db, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null }; later(() => seen.mode === "blocked" ? ask.onerror?.() : ask.onsuccess?.()); return ask; } } };
}

async function scene(body: (s: { idb: ReturnType<typeof memoryIdb>; store: Storage; step: (ms?: number) => Promise<void>; start: (host?: string) => Promise<Omit<ReturnType<typeof fakeHost>, "live"> & { live: { all(): { title: string }[]; stop(): void }; sent: () => unknown; stop: () => void }>; stores: Awaited<ReturnType<typeof bundleStores>> }) => Promise<void>, withIdb = true) {
  const stores = await bundleStores();
  const g = globalThis as { localStorage?: Storage; indexedDB?: unknown };
  const was = { l: g.localStorage, i: g.indexedDB }; const idb = memoryIdb(); const store = memoryStorage();
  g.localStorage = store; g.indexedDB = withIdb ? idb.factory : undefined;
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  const step = async (ms = 0) => { mock.timers.tick(ms); await settle(); await settle(); };
  const start = async (id?: string) => {
    const end = stores.startLastKnownClient(); if (id) stores.noteLastKnownHost(id);
    const host = fakeHost(true, { "follow.list": { workspaces: [], full: false, revision: 1, since: 1, removed: [], error: null } });
    const live = stores.createLiveStore(host.client as never) as unknown as { all(): { title: string }[]; stop(): void };
    await step();
    return { ...host, live, sent: () => { const s = host.subscribed.find(x => x.name === "follow.workspaces-feed"); return s ? JSON.parse(s.sent) : null; }, stop: () => { stores.keepLastKnown(); live.stop(); end(); } };
  };
  try { await body({ idb, store, step, start, stores }); }
  finally { stores.clearLastKnown(); await settle(); idb.close(); mock.timers.reset(); g.localStorage = was.l; g.indexedDB = was.i; }
}
const whole = (revision: number, ...workspaces: unknown[]) => ({ revision, full: true, workspaces, removed: [], error: null });

test("a big list draws from IndexedDB and the feed asks for what changed since", { timeout: 60_000 }, () => scene(async ({ idb, store, step, start }) => {
  const first = await start("srv_harbor");
  first.push("follow.workspaces-feed", whole(40, ws("w1", "Lantern repair"), ...BIG, ws("w2", "Harbor map"))); await step();
  first.stop(); await step();
  assert.ok(idb.rows.get(KEY)!.length > LAST_KNOWN_MAX_CHARS);
  assert.ok(isLargeMark(store.getItem(KEY)) && store.getItem(KEY)!.length < 200, "localStorage holds only the marker");
  const second = await start("srv_harbor");
  try {
    assert.deepEqual(second.sent(), { patch: true, maps: true, since: 40 });
    assert.deepEqual(second.live.all().map(w => w.title).filter(t => t !== "Kiln schedule").sort(), ["Harbor map", "Lantern repair"]);
    second.push("follow.workspaces-feed", { revision: 50, since: 40, full: false, workspaces: [ws("w2", "Harbor map, redrawn")], removed: [], error: null }); await step();
    assert.deepEqual(second.live.all().map(w => w.title).filter(t => t !== "Kiln schedule").sort(), ["Harbor map, redrawn", "Lantern repair"]);
  } finally { second.stop(); await step(); }
  // Another host's client never draws it.
  const other = await start("srv_kiln");
  try { assert.deepEqual(other.sent(), { patch: true, maps: true }); assert.deepEqual(other.live.all(), []); } finally { other.stop(); }
}));

test("a list drawn from IndexedDB takes an agent's change by key, without reading the list again", { timeout: 60_000 }, () => scene(async ({ idb, step, start }) => {
  const crew = (taskAgents: ListWorkspace["taskAgents"]) => ({ ...ws("w1", "Lantern repair"), taskAgents } as ListWorkspace);
  const before = crew({ "agent-1": { title: "Trims the wicks", state: "idle" }, "agent-2": { title: "Fills the oil", state: "working" }, "agent-3": { title: "Counts lanterns", state: "idle" } });
  const after = crew({ "agent-1": { title: "Trims the wicks", state: "idle" }, "agent-2": { title: "Fills the oil", state: "idle" } });
  const first = await start();
  first.push("follow.workspaces-feed", whole(40, before, ...BIG)); await step(); first.stop(); await step();
  assert.equal(idb.rows.size, 1);
  const second = await start();
  try {
    assert.deepEqual(second.sent(), { patch: true, maps: true, since: 40 });
    const patch = diffEntry(before, after, { maps: true })!;
    assert.deepEqual(patch, { maps: { taskAgents: { set: { "agent-2": { title: "Fills the oil", state: "idle" } }, drop: ["agent-3"] } } });
    const reads = () => second.calls.filter(c => c.name === "follow.list").length; const was = reads();
    second.push("follow.workspaces-feed", { revision: 41, since: 40, full: false, workspaces: [], patches: [{ id: "w1", from: 40, to: 41, ...patch }], removed: [], error: null }); await step();
    const held = second.live.all() as unknown as { id: string; taskAgents?: unknown }[];
    assert.deepEqual(held.find(w => w.id === "w1")!.taskAgents, after.taskAgents);
    assert.equal(held.length, BIG.length + 1, "the kept list stays");
    assert.equal(reads(), was, "the patch fits the kept copy, so nothing is read whole");
  } finally { second.stop(); }
}));

test("on screen it is written at most every 30 s, and not again when nothing changed", { timeout: 60_000 }, () => scene(async ({ idb, step, start }) => {
  const c = await start();
  try {
    c.push("follow.workspaces-feed", whole(10, ws("w1", "Lantern repair"), ...BIG)); await step();
    for (let i = 1; i < 20; i++) { c.push("follow.workspaces-feed", { revision: 10 + i, since: 9 + i, full: false, workspaces: [ws("w2", `Harbor map ${i}`)], removed: [], error: null }); await step(1_000); }
    assert.equal(idb.seen.puts, 0, "no write on a push");
    await step(LARGE_KEEP_MS);
    assert.equal(idb.seen.puts, 1);
    await step(LARGE_KEEP_MS * 3);
    assert.equal(idb.seen.puts, 1);
  } finally { c.stop(); await step(); }
  assert.equal(idb.seen.puts, 1, "stopping with nothing new writes nothing");
}));

test("a list that fits stays in localStorage, and takes the large copy's place", { timeout: 60_000 }, () => scene(async ({ idb, store, step, start }) => {
  const a = await start();
  a.push("follow.workspaces-feed", whole(10, ws("w1", "Lantern repair"), ...BIG)); await step(); a.stop(); await step();
  assert.equal(idb.rows.size, 1);
  const b = await start();
  b.push("follow.workspaces-feed", whole(20, ws("w1", "Lantern repair"))); await step(); b.stop(); await step();
  assert.ok(!isLargeMark(store.getItem(KEY)) && store.getItem(KEY)!.includes("Lantern repair"));
  assert.equal(idb.rows.size, 0, "the large copy is gone");
}));

for (const mode of ["full", "blocked"] as const) test(`IndexedDB that is ${mode}: nothing kept, nothing waits`, { timeout: 60_000 }, () => scene(async ({ idb, store, step, start }) => {
  idb.seen.mode = mode;
  const a = await start();
  a.push("follow.workspaces-feed", whole(10, ws("w1", "Lantern repair"), ...BIG)); await step(); a.stop(); await step();
  assert.equal(store.getItem(KEY), null);
  const b = await start();
  try { assert.deepEqual(b.sent(), { patch: true, maps: true }, "asked at once, whole"); } finally { b.stop(); }
}));

test("a read that never answers holds the feed no longer than the wait", { timeout: 60_000 }, () => scene(async ({ idb, step, start }) => {
  const a = await start();
  a.push("follow.workspaces-feed", whole(10, ws("w1", "Lantern repair"), ...BIG)); await step(); a.stop(); await step();
  idb.seen.mode = "stuck";
  const b = await start();
  try { for (let ms = 0; ms < LARGE_WAIT_MS; ms += 25) { assert.equal(b.sent(), null); await step(25); } assert.deepEqual(b.sent(), { patch: true, maps: true }); } finally { b.stop(); }
}));

// 2026-12-24, a big install: the page froze for 1.2-1.8 s as Follow-up started. The wait ran out in the freeze, so the
// feed asked for the whole 2.2 MB list 0.1-0.4 s before the kept copy arrived, on every open.
test("a page that freezes while it starts still waits for the kept list", { timeout: 60_000 }, () => scene(async ({ idb, step, start }) => {
  const a = await start();
  a.push("follow.workspaces-feed", whole(40, ws("w1", "Lantern repair"), ...BIG)); await step(); a.stop(); await step();
  idb.seen.mode = "held";
  // A freeze: every timer set before it is due when it ends and fires once; what those set waits for its own turn.
  const g = globalThis as unknown as { setTimeout: unknown; clearTimeout: unknown }; const was = { set: g.setTimeout, clear: g.clearTimeout };
  let timers: { run: () => void }[] = [];
  g.setTimeout = (run: () => void) => { const t = { run }; timers.push(t); return t; }; g.clearTimeout = (t: unknown) => { timers = timers.filter(x => x !== t); };
  const freeze = () => { const due = timers; timers = []; for (const t of due) t.run(); };
  try {
    const b = await start();
    try {
      for (let i = 0; i < 3; i++) { freeze(); await settle(); }
      assert.equal(b.sent(), null, "the freezes don't use up the wait");
      idb.seen.mode = "ok"; for (const run of idb.seen.held.splice(0)) run(); await settle(); await settle();
      assert.deepEqual(b.sent(), { patch: true, maps: true, since: 40 });
    } finally { b.stop(); }
  } finally { g.setTimeout = was.set; g.clearTimeout = was.clear; }
}));

test("clearing the records clears IndexedDB too", { timeout: 60_000 }, () => scene(async ({ idb, step, start, stores }) => {
  const a = await start();
  a.push("follow.workspaces-feed", whole(10, ws("w1", "Lantern repair"), ...BIG)); await step(); a.stop(); await step();
  assert.equal(idb.rows.size, 1);
  stores.clearLastKnown(); await step();
  assert.equal(idb.rows.size, 0);
}));
