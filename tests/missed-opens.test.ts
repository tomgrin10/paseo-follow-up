import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { MissedOpens, UNLISTED_TRIES } from "../server/missed-opens";

test("a missed open is asked about again until Paseo answers, less and less often, and at once when it is back", async t => {
  mock.timers.enable({ apis: ["setTimeout"] }); t.after(() => mock.timers.reset());
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  let up = false; const asked: string[] = []; const missed = new MissedOpens();
  const add = (id: string, answer = true) => missed.add(id, async () => { asked.push(id); if (!up) throw new Error("Paseo is away"); return answer; });
  add("a"); add("b"); add("a");
  for (let i = 0; i < 480; i++) { mock.timers.tick(250); await settle(); }
  assert.ok(asked.length >= 8 && asked.length <= 16, `two minutes away: ${asked.length} tries`);
  assert.ok(asked.every(id => id === "a"), "one failure answers for the others");
  asked.length = 0; up = true; missed.now(); await settle();
  assert.deepEqual(asked, ["a", "b"]);
  mock.timers.tick(60_000); missed.now(); await settle(); assert.equal(asked.length, 2, "each once, then nothing is left to ask");
  asked.length = 0; add("unlisted", false);
  for (let i = 0; i < 480; i++) { mock.timers.tick(250); await settle(); }
  assert.equal(asked.length, UNLISTED_TRIES, "an agent Paseo never lists is given up on");
  asked.length = 0; up = false; add("c"); missed.stop(); mock.timers.tick(60_000); await settle(); assert.equal(asked.length, 0, "nothing after stop");
});
