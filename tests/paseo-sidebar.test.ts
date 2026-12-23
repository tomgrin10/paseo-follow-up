// Invariant 1300 (`paseo-s-sidebar-comes-back`): the Pull requests page closes Paseo's sidebar while it is open, and opens
// again only what it closed itself. A made-up app stands in for Paseo: one button, one remembered open/closed state.
import test from "node:test";
import assert from "node:assert/strict";
import { SidebarHold, type SidebarPage } from "../shared/sidebar-hold";
import { mergeViewChoices, viewChoice } from "../shared/view-choices";

/** Paseo as this sees it. `reload` starts a new page over the same device storage and the same remembered sidebar. */
function app(open = true) {
  const s = { open, presses: 0, button: true, says: true, wide: true, kept: false, watchers: new Set<() => void>(), soon: [] as (() => void)[] };
  const page: SidebarPage = {
    button: () => s.button && s.says ? { open: s.open, press: () => { s.presses++; toggle(); } } : null,
    wide: () => s.wide,
    watch: f => { s.watchers.add(f); return () => { s.watchers.delete(f); }; },
    soon: f => { s.soon.push(f); },
    kept: { get: () => s.kept, set: on => { s.kept = on; } },
  };
  const changed = () => { for (const f of [...s.watchers]) f(); };
  const toggle = () => { s.open = !s.open; changed(); };
  const settle = () => { for (const f of s.soon.splice(0)) f(); };
  let hold = new SidebarHold(page);
  return { s, changed, person: toggle, settle, hold: () => hold, reload: () => { s.watchers.clear(); s.soon.length = 0; hold = new SidebarHold(page); return hold; } };
}

test("opening the page closes an open sidebar, and leaving opens it again", () => {
  const a = app(), leave = a.hold().enter();
  assert.equal(a.s.open, false);
  leave(); leave(); a.settle();
  assert.deepEqual([a.s.open, a.s.presses, a.s.kept, a.s.watchers.size], [true, 2, false, 0], "back, and nothing is left watching");
});

test("a sidebar the person had closed is never touched", () => {
  const a = app(false), leave = a.hold().enter();
  leave(); a.settle();
  assert.deepEqual([a.s.open, a.s.presses], [false, 0]);
});

test("a sidebar the person opens on the page is theirs for that visit, closed again or not; the next visit starts anew", () => {
  for (const closesAgain of [false, true]) {
    const a = app(), leave = a.hold().enter();
    a.person();
    assert.equal(a.s.open, true, "left alone");
    if (closesAgain) a.person();
    leave(); a.settle();
    assert.deepEqual([a.s.open, a.s.presses], [!closesAgain, 1], "as the person left it");
    if (!closesAgain) { a.hold().enter(); assert.equal(a.s.open, false); }
  }
});

test("no button, one that doesn't say, or a phone's width: nothing happens", () => {
  for (const off of ["button", "says", "wide"] as const) {
    const a = app(); a.s[off] = false;
    const leave = a.hold().enter(); leave(); a.settle();
    assert.deepEqual([a.s.open, a.s.presses, a.s.watchers.size], [true, 0, 0], off);
  }
});

test("a screen without the button, or a narrow window, waits: the sidebar opens once it can", () => {
  for (const off of ["button", "wide"] as const) {
    const a = app(), leave = a.hold().enter();
    a.s[off] = false; leave(); a.settle(); a.changed();
    assert.equal(a.s.open, false, off);
    a.s[off] = true; a.changed();
    assert.deepEqual([a.s.open, a.s.watchers.size], [true, 0], off);
  }
});

test("another host's copy, or the page drawn anew, takes over without a flicker", () => {
  const a = app(), leave = a.hold().enter();
  leave(); const second = a.hold().enter(); a.settle();
  assert.deepEqual([a.s.open, a.s.presses], [false, 1]);
  second(); a.settle();
  assert.equal(a.s.open, true);
  const x = a.hold().enter(), y = a.hold().enter();
  x(); a.settle(); assert.equal(a.s.open, false, "one is still up");
  y(); a.settle(); assert.equal(a.s.open, true);
});

test("a reload never leaves the sidebar closed for good, on the page or elsewhere", () => {
  const a = app(); a.hold().enter();
  const leave = a.reload().enter();
  assert.deepEqual([a.s.open, a.s.presses], [false, 1], "back on the page: still closed, and still owed");
  leave(); a.settle();
  assert.equal(a.s.open, true);
  const b = app(); b.hold().enter();
  b.s.button = false; b.reload().restore(); // elsewhere, before Paseo drew its button
  b.s.button = true; b.changed();
  assert.deepEqual([b.s.open, b.s.kept], [true, false]);
  const c = app(false); c.reload().restore();
  assert.equal(c.s.open, false, "a start owes nothing Follow-up didn't close");
});

test("the choice is off until saved, and agents set it like the page's others", () => {
  assert.equal(viewChoice({ view_choices: {} }, "prs_sidebar"), undefined);
  assert.deepEqual(mergeViewChoices({ prs_group: "stack" }, { prs_sidebar: "hidden" }), { prs_group: "stack", prs_sidebar: "hidden" });
  assert.deepEqual(mergeViewChoices({ prs_sidebar: "hidden" }, { prs_sidebar: null }), {});
  assert.throws(() => mergeViewChoices({}, { prs_sidebar: "open" }), /prs_sidebar can't be/);
});
