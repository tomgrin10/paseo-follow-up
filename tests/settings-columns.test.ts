// Settings on a wide window (invariant 062): a page's groups stand in two columns where there is room for both, and a
// window made narrower or wider never starts an open setup over (what was typed in it stays).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as ce, useEffect } from "react";
import { act, create } from "./support/render";

const { ColumnsProvider, Halves, columnsIn } = await import("../client/settings-columns");

test("two columns only where each has room", () => {
  // 1440 and 1920 windows with Paseo's sidebar, 2000 with it, 2560: less the sidebar (~280), the list (248) and the page's edges (80).
  assert.deepEqual([1440, 1920, 2000, 2560].map(w => columnsIn(w - 280 - 248 - 80)), [1, 2, 2, 2]);
});

test("a window that gets another number of columns keeps both halves mounted", async () => {
  const seen: string[] = [];
  const Half = ({ name }: { name: string }) => { useEffect(() => { seen.push(`${name} in`); return () => { seen.push(`${name} out`); }; }, []); return null; };
  const at = (columns: number) => ce(ColumnsProvider, { value: columns }, ce(Halves, null as never, ce(Half, { name: "first", key: "a" }), ce(Half, { name: "second", key: "b" })));
  let r: any;
  await act(async () => { r = create(at(1)); });
  const direction = () => r.toJSON().props.style.flexDirection ?? "column";
  assert.equal(direction(), "column");
  await act(async () => { r.update(at(2)); });
  assert.equal(direction(), "row");
  await act(async () => { r.update(at(1)); });
  assert.deepEqual(seen, ["first in", "second in"]);
  await act(async () => { r.unmount(); });
});

test("the first half lies over the second: its last group's open tip can reach past a short card", async () => {
  const { StyleSheet } = await import("react-native");
  for (const columns of [1, 2]) {
    let r: any;
    await act(async () => { r = create(ce(ColumnsProvider, { value: columns }, ce(Halves, null as never, null, null))); });
    const rise = r.toJSON().children.map((half: any) => (StyleSheet.flatten(half.props.style) as { zIndex?: number }).zIndex ?? 0);
    assert.ok(rise[0] > rise[1], `${columns}: ${rise}`);
    await act(async () => { r.unmount(); });
  }
});

test("every settings page is in two halves", () => {
  for (const file of ["settings", "connections", "agents-page", "new-settings", "display"]) assert.match(readFileSync(new URL(`../client/${file}.tsx`, import.meta.url), "utf8"), /<Halves>/, `client/${file}.tsx`);
});
