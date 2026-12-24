import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { DaemonConnectError } from "../server/daemon";
import { ANSWERED_TRIES, MissedOpens } from "../server/missed-opens";

test("a missed open is asked about again until Paseo answers, less and less often, and at once when it is back", async t => {
  mock.timers.enable({ apis: ["setTimeout"] }); t.after(() => mock.timers.reset());
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  let up = false; const asked: string[] = []; const missed = new MissedOpens();
  const add = (id: string, answer = true) => missed.add(id, async () => { asked.push(id); if (!up) throw new DaemonConnectError("ws://127.0.0.1:1/ws", new Error("refused")); return answer; });
  add("a"); add("b"); add("a");
  for (let i = 0; i < 480; i++) { mock.timers.tick(250); await settle(); }
  assert.ok(asked.length >= 8 && asked.length <= 16, `two minutes away: ${asked.length} tries`);
  assert.ok(asked.every(id => id === "a"), "one failure answers for the others");
  asked.length = 0; up = true; missed.now(); await settle();
  assert.deepEqual(asked, ["a", "b"]);
  mock.timers.tick(60_000); missed.now(); await settle(); assert.equal(asked.length, 2, "each once, then nothing is left to ask");
  asked.length = 0; up = false; add("c"); missed.stop(); mock.timers.tick(60_000); await settle(); assert.equal(asked.length, 0, "nothing after stop");
});

test("a workspace that can't be followed yet never holds up the others, and its tries end", async t => {
  mock.timers.enable({ apis: ["setTimeout"] }); t.after(() => mock.timers.reset());
  const minutes = async (n: number) => { for (let i = 0; i < n * 240; i++) { mock.timers.tick(250); for (let j = 0; j < 20; j++) await Promise.resolve(); } };
  const missed = new MissedOpens(); t.after(() => missed.stop()); const asked = { bad: 0, unlisted: 0, good: 0 };
  missed.add("bad", async () => { asked.bad++; throw new Error("this workspace can't be read"); });
  missed.add("unlisted", async () => { asked.unlisted++; return false; });
  missed.add("good", async () => { asked.good++; return true; });
  await minutes(0.1); assert.equal(asked.good, 1, "followed on the first round");
  await minutes(2.5); assert.ok(asked.bad < ANSWERED_TRIES, "still asked about minutes into a busy start");
  await minutes(10); assert.deepEqual(asked, { bad: ANSWERED_TRIES, unlisted: ANSWERED_TRIES, good: 1 });
});
