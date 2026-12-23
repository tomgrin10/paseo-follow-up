import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { ListCache } from "../server/list-cache";
import { ValueFeed, WorkspacesFeed, type WorkspacesEvent } from "../server/feeds";
import type { State } from "../shared/model";
import { workspace } from "./fixtures";

/**
 * feeds-pace-a-burst. 2026-12-23, a big install: the worker's pass over every workspace after a start saved them one by
 * one, each save was a push, and each push made the open page work out and draw Home again: some 370 times in 10 s,
 * while the developer was opening a workspace. A minute stands in for the pace, so a slow machine changes nothing.
 */
const MINUTE = 60_000, COUNT = 200;
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const list = (titles: string[]): State => ({ workspaces: titles.map((title, i) => Object.freeze(workspace({ id: `w${i}`, title }))) } as unknown as State);

test("feeds-pace-a-burst: a pass over every workspace is two pushes, and the last one carries everything", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const titles = Array.from({ length: COUNT }, (_, i) => `Workspace ${i}`);
    let state = list(titles);
    const feed = new WorkspacesFeed(new ListCache(), async () => state, () => null, undefined, MINUTE);
    const got: WorkspacesEvent[] = [];
    const stop = feed.serve(undefined, async e => { got.push(e); }); await flush();
    assert.equal(got.length, 1, "the first value goes at once");
    for (let i = 0; i < COUNT; i++) {
      state = { workspaces: state.workspaces.map((w, k) => k === i ? Object.freeze({ ...w, title: `Read ${k}` }) : w) } as State;
      void feed.changed(); await new Promise(r => setImmediate(r));
    }
    assert.equal(got.length, 1, "nothing more while the pace holds");
    mock.timers.tick(MINUTE); await flush();
    assert.equal(got.length, 2);
    assert.equal(got[1]!.workspaces.length, COUNT);
    assert.equal(got[1]!.since, got[0]!.revision, "a delta on the copy the client holds");
    stop();
  } finally { mock.timers.reset(); }
});

test("feeds-pace-a-burst: a new subscriber and a read the developer asked for never wait", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let state = list(["One"]);
    const feed = new WorkspacesFeed(new ListCache(), async () => state, () => null, undefined, MINUTE);
    const a: WorkspacesEvent[] = [], b: WorkspacesEvent[] = [];
    const stopA = feed.serve(undefined, async e => { a.push(e); }); await flush();
    state = list(["Two"]); void feed.changed(); await flush();
    assert.equal(a.length, 1, "held by the pace");
    const stopB = feed.serve(undefined, async e => { b.push(e); }); await flush();
    assert.equal(b.length, 1, "a page that just opened gets its list now");
    assert.equal(a.length, 2, "and the held change goes with it");
    state = list(["Three"]); void feed.changed(); await flush();
    assert.equal(a.length, 2);
    void feed.changed({ readsNow: true }); await flush();
    assert.equal(a.length, 3, "the developer's own read shows when it lands");
    stopA(); stopB();
  } finally { mock.timers.reset(); }
});

test("feeds-pace-a-burst: a whole-value feed paces the same, ending on the newest value", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let value = 0; let reads = 0;
    const feed = new ValueFeed({ read: async () => { reads++; return value; }, paceMs: MINUTE });
    const got: number[] = [];
    const stop = feed.serve(async v => { got.push(v); }); await flush();
    for (let i = 1; i <= COUNT; i++) { value = i; void feed.changed(); await new Promise(r => setImmediate(r)); }
    assert.deepEqual(got, [0]);
    mock.timers.tick(MINUTE); await flush();
    assert.deepEqual(got, [0, COUNT]); assert.equal(reads, 2, "the worker reads its value once for the burst");
    stop();
  } finally { mock.timers.reset(); }
});
