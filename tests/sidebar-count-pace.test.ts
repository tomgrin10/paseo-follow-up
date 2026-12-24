// the-sidebar-count-wakes-once-per-burst. 2026-12-23, a big install: the sidebar's number built Home's whole model for
// every change of a burst, about 20 ms each, so scrolling a chat dropped frames for a number that hadn't moved.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { createElement as ce, Fragment, type ReactNode } from "react";
import { until } from "./support/until";
import { workspace } from "./fixtures";
import { listEntry } from "../shared/list";
import { DEFAULT_HOME_VIEW } from "../shared/home-arrange";

register("./support/native/hooks.mjs", import.meta.url);
const { create, act } = await import("react-test-renderer" as string) as { create: (el: unknown) => { unmount(): void; update(el: unknown): void }; act: (f: () => Promise<void> | void) => Promise<void> };
const { homeBuilds, useSidebarNeeds, useHomeCounts } = await import("../client/home-data");
const { countNow } = await import("../client/count-pace");
const { patchNow } = await import("../client/pending-patches");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function store<T extends object>(values: T) {
  const listeners = new Set<() => void>(); let version = 0;
  return Object.assign(values, { subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; }, version: () => version, bump() { version++; for (const l of [...listeners]) l(); }, size: () => listeners.size });
}
const asking = (id: string) => listEntry(workspace({ id, title: id, mainAgentId: `a-${id}`, questions: [{ id: `q-${id}`, title: "Ship the export?", status: "open", text: "", options: [{ letter: "A", label: "Ship it" }, { letter: "B", label: "Hold" }], recommend: "A", askedAt: "2026-12-23T08:00:00.000Z" }] as never }));
async function mounted(read: (s: never) => { count: number; reader: ReactNode }) {
  const held = { tracked: [listEntry(workspace({ id: "w0", title: "Zero" }))] };
  const live = store({ all: () => held.tracked, get: (id: string) => held.tracked.find(w => w.id === id) });
  const inbox = store({ rows: () => [] }), paseo = store({ all: () => [], get: () => undefined });
  const none: never[] = [], compass = {}, usage = { resources: null }, queue = { needs: [] };
  const extras = store({ view: () => DEFAULT_HOME_VIEW, sort: () => "priority", active: () => ({ home: "any", sidebar: "any" }), priorities: () => none, overseer: () => null, usage: () => usage, queue: () => queue, compass: () => compass, context: () => none, alerts: () => none });
  const sources = { inbox, live, paseo, extras } as never; let shown = -1;
  const Count = (_: { host?: number }) => { const { count, reader } = read(sources); shown = count; return ce(Fragment, null, reader); };
  let r!: { unmount(): void; update(el: unknown): void };
  await act(() => { r = create(ce(Count)); });
  const rested = () => act(() => new Promise<void>(done => { countNow(); setTimeout(done, 260); })); // fixed-wait: the pace itself
  await rested();
  return { held, live, inbox, paseo, shown: () => shown, rested, redraw: (host: number) => act(() => r.update(ce(Count, { host }))), end: () => act(() => r.unmount()) };
}

test("the-sidebar-count-wakes-once-per-burst: the first change shows at once, the rest of the burst builds once", async () => {
  const m = await mounted(useSidebarNeeds);
  try {
    let builds = homeBuilds();
    m.held.tracked = [...m.held.tracked, asking("w1")];
    await act(() => { m.live.bump(); });
    assert.equal(m.shown(), 1, "after a quiet moment a change shows at once"); assert.equal(homeBuilds() - builds, 1);
    builds = homeBuilds();
    for (let i = 2; i < 22; i++) { m.held.tracked = [...m.held.tracked, asking(`w${i}`)]; await act(() => { m.live.bump(); m.inbox.bump(); m.paseo.bump(); }); await m.redraw(i); }
    await act(() => until(() => m.shown() === 21, "the burst's last change shows by itself"));
    const n = homeBuilds() - builds;
    assert.ok(n >= 1 && n <= 4, `${n} models for 20 changes, with Paseo drawing the row again after each`);
  } finally { await m.end(); }
  assert.equal(m.live.size() + m.inbox.size() + m.paseo.size(), 0, "nothing listens after it leaves");
});

test("the-sidebar-count-wakes-once-per-burst: what the developer did never waits", async () => {
  const m = await mounted(useSidebarNeeds);
  try {
    m.held.tracked = [...m.held.tracked, asking("w1")];
    await act(() => { m.live.bump(); });
    m.held.tracked = m.held.tracked.slice(0, 1);
    await act(() => { m.live.bump(); });
    assert.equal(m.shown(), 1, "inside the burst's wait");
    await act(() => { patchNow("w1", "later", {}).drop(); });
    assert.equal(m.shown(), 0, "a click wakes it in its own frame");
  } finally { await m.end(); }
});

test("the-sidebar-count-wakes-once-per-burst: Home itself still follows each change", async () => {
  const m = await mounted(s => ({ count: useHomeCounts(s).needs, reader: null }));
  try {
    for (let i = 1; i < 6; i++) { m.held.tracked = [...m.held.tracked, asking(`w${i}`)]; await act(() => { m.live.bump(); }); assert.equal(m.shown(), i); }
  } finally { await m.end(); }
});
