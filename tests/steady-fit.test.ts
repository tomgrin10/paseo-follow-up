import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fitLatch, foldsMore, settleFit } from "../shared/steady-fit";
import { INVARIANTS } from "../shared/status-invariants";

/**
 * a-fit-never-flips (2026-12-20): a pinned Home row flipped between its red PR chip and "+1" several times a second.
 * Folding the chip widened the rail by the count's room, the chip fit again, the count went, the rail narrowed. This
 * models that rail: the room it measures is `room` plus `grows` while the chip is folded.
 */
const rail = (room: number, grows: number, chip: number) => (drawn: string) => chip > room + (drawn ? grows : 0) ? "0" : "";
const frames = (ask: (drawn: string) => string, step: (drawn: string, asked: string) => string, n = 24) => {
  const seen = [""]; for (let i = 0; i < n; i++) seen.push(step(seen[seen.length - 1], ask(seen[seen.length - 1])));
  return { last: seen[seen.length - 1], changes: seen.filter((x, i) => i && x !== seen[i - 1]).length };
};

test("the rail as it was (draw what the last measure asked) flips at the edge width every frame", () => {
  const { changes } = frames(rail(100, 12, 106), (_, asked) => asked);
  assert.ok(changes > 10, `the old fit flips (${changes} changes): this is the bug the latch fixes`);
});

test("through the latch the same rail changes once, to the folded chip, and holds", () => {
  const latch = fitLatch();
  const { last, changes } = frames(rail(100, 12, 106), (drawn, asked) => settleFit(latch, "at:a", drawn, asked, foldsMore));
  assert.equal(changes, 1, "one change, then it holds");
  assert.equal(last, "0", "the folded side: its chips are whole");
});

test("a wider row brings the chip back, and a rail without feedback is never held", () => {
  const latch = fitLatch();
  let drawn = "";
  for (let i = 0; i < 6; i++) drawn = settleFit(latch, "at:a", drawn, rail(100, 12, 106)(drawn), foldsMore);
  assert.equal(drawn, "0");
  for (let i = 0; i < 6; i++) drawn = settleFit(latch, "at:b", drawn, rail(120, 12, 106)(drawn), foldsMore);
  assert.equal(drawn, "", "the row grew by 20 px: the chip fits whole and shows");
  for (let i = 0; i < 6; i++) drawn = settleFit(latch, "at:c", drawn, rail(80, 12, 106)(drawn), foldsMore);
  assert.equal(drawn, "0", "narrower again: folded, without a flip");
  assert.equal(foldsMore("", "0,1"), "0,1"); assert.equal(foldsMore("1", "0"), "1", "a tie keeps what is drawn");
});

test("ChipRail decides through the latch, keyed on the row's width, never the width its own fit changes", async () => {
  const src = await readFile(join(import.meta.dirname, "..", "client/home-list.tsx"), "utf8");
  const i = src.indexOf("function ChipRail("); const rail = src.slice(i, src.indexOf("\n}", i));
  assert.match(rail, /setHiddenKey\(drawn => settleFit\(latch\.current, at, drawn, asked, foldsMore\)\)/);
  assert.match(rail, /parentElement/, "the latch's width is the row's (the rail's parent), which no fit changes");
  assert.match(rail, /ref=\{railEl as never\} testID="follow-up-row-chips"/);
  // CodeRabbit on #1121: a latch keyed only on the sig and the row's width held a fold after the shown title, a search
  // hit's line or the Interface size changed the room. Every input the decision doesn't drive is in the key.
  assert.match(rail, /const at = `\$\{s\.sig\}\|\$\{!!s\.pr\}\|\$\{words\}\|\$\{own\}\|/, "the key: sig, PR, the row's words, the chips' own widths, the row's width");
  assert.match(rail, /\[chips\.length, s\.sig, !!s\.pr, words\]/, "refit sees the row's current words");
  assert.match(src, /a\.dim === b\.dim && a\.words === b\.words && a\.reserve === b\.reserve\);/, "a words-only change re-renders the rail, and so does a reserve-only one (an Interface size change: the hold's cap)");
  assert.match(src, /<ChipRail s=\{rail\} c=\{c\} dim=\{older\} words=\{\[titleText, lineText\(s, hit\)/, "the row passes what it draws beside the rail");
});

test("a-fit-never-flips is a status invariant and holds", () => {
  const inv = INVARIANTS.find(x => x.id === "a-fit-never-flips");
  assert.ok(inv, "listed in INVARIANTS");
  assert.equal(inv.check({} as never, 0), null);
});
