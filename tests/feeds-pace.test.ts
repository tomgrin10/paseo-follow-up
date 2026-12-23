import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { ListCache } from "../server/list-cache";
import { FEED_BURST, ValueFeed, WorkspacesFeed, type WorkspacesEvent } from "../server/feeds";
import type { State } from "../shared/model";
import { workspace } from "./fixtures";

/**
 * feeds-pace-a-burst. 2026-12-23, a big install: the worker's pass over every workspace after a start saved them one by
 * one, each save was a push, and each push made the open page work out and draw Home again: some 370 times in 10 s,
 * while the developer was opening a workspace. A minute stands in for the pace, so a slow machine changes nothing.
 */
const MINUTE = 60_000, COUNT = 300;
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const list = (titles: string[]): State => ({ workspaces: titles.map((title, i) => Object.freeze(workspace({ id: `w${i}`, title }))) } as unknown as State);

test("feeds-pace-a-burst: a pass over every workspace is a few pushes, and the last one carries everything", async () => {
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
    assert.equal(got.length, FEED_BURST, "the first few go at once, then nothing while the pace holds");
    mock.timers.tick(MINUTE); await flush();
    assert.equal(got.length, FEED_BURST + 1);
    const last = got.at(-1)!;
    assert.equal(last.workspaces.length, COUNT - (FEED_BURST - 1), "everything not sent yet");
    assert.equal(last.since, got.at(-2)!.revision, "a delta on the copy the client holds");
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
    for (let i = 1; i < FEED_BURST; i++) { state = list([`Early ${i}`]); void feed.changed(); await flush(); }
    assert.equal(a.length, FEED_BURST, "ordinary changes are never held");
    state = list(["Two"]); void feed.changed(); await flush();
    assert.equal(a.length, FEED_BURST, "held by the pace");
    const stopB = feed.serve(undefined, async e => { b.push(e); }); await flush();
    assert.equal(b.length, 1, "a page that just opened gets its list now");
    assert.equal(a.length, FEED_BURST + 1, "and the held change goes with it");
    state = list(["Three"]); void feed.changed(); await flush();
    assert.equal(a.length, FEED_BURST + 1);
    void feed.changed({ readsNow: true }); await flush();
    assert.equal(a.length, FEED_BURST + 2, "the developer's own read shows when it lands");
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
    assert.equal(got.length, FEED_BURST);
    mock.timers.tick(MINUTE); await flush();
    assert.equal(got.length, FEED_BURST + 1); assert.equal(got.at(-1), COUNT); assert.equal(reads, FEED_BURST + 1, "the worker reads its value once for the burst");
    stop();
  } finally { mock.timers.reset(); }
});
