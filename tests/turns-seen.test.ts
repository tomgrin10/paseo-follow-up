import test from "node:test";
import assert from "node:assert/strict";
import { TurnsSeen } from "../server/turns-seen";

// a-line-message-is-kept-until-answered: whether an agent is in a turn, whatever order Paseo tells its starts and ends in.
// Three messages reached an Assistant out of usage at once (2026-12-24): each turn failed within 30 ms, and it looked busy for good.
test("once every turn has ended the agent is in none, in any order of the events", () => {
  const events = ["s1", "e1", "s2", "e2", "s3", "e3"];
  const orders = (rest: string[]): string[][] => rest.length ? rest.flatMap((x, i) => orders(rest.filter((_, j) => j !== i)).map(o => [x, ...o])) : [[]];
  for (const order of orders(events)) {
    const seen = new TurnsSeen();
    for (const e of order) e[0] === "s" ? seen.started("a", e) : seen.ended("a", `s${e[1]}`);
    assert.deepEqual([seen.open("a"), seen.running("a")], [false, false], order.join(" "));
  }
});

test("a running turn stays open while an older one's end is told late; ends without an id close it", () => {
  const seen = new TurnsSeen();
  assert.equal(seen.known("a"), false);
  seen.started("a", "t1"); seen.started("a", "t2");
  assert.equal(seen.ended("a", "t1"), true, "a newer one took its place");
  assert.deepEqual([seen.known("a"), seen.open("a"), seen.running("a")], [true, true, true]);
  assert.equal(seen.ended("a", null), false); assert.equal(seen.open("a"), false);
  seen.started("b", null); assert.deepEqual([seen.open("b"), seen.running("b")], [true, false]);
  seen.forget("b"); assert.equal(seen.known("b"), false);
});
