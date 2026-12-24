import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hostVersionAtLeast, TOOLS_REATTACH_SINCE } from "../server/host-features";
import { ToolsInstance } from "../server/tools-instance";
import { tempDir } from "./support/store-temp-dir";

/** A worker in `dir` that holds the lock. */
const holder = (dir: string) => { const tools = new ToolsInstance(dir); tools.hold(); return tools; };
/** One worker's start in `dir`; `reads` are what the daemon answers, one per ask (an Error: the read fails). */
function worker(dir: string, reads: unknown[]) {
  const tools = holder(dir); let asked = 0;
  const reattaches = hostVersionAtLeast(TOOLS_REATTACH_SINCE, async () => {
    const version = reads[asked++]; if (version instanceof Error) throw version;
    return version === null ? null : { version };
  });
  return { tools, ask: () => tools.ask(reattaches), asked: () => asked };
}
const mark = async (dir: string) => JSON.parse(await readFile(join(dir, "tools-instance.json"), "utf8")) as { instance: string; reattaches?: boolean };

test("an unknown Paseo version keeps the last worker's answer and is asked again until known", async t => {
  for (const [known, reattaches] of [["0.17.5", true], ["0.17.4", undefined]] as const) {
    const dir = await tempDir(t, "tools-instance-");
    await writeFile(join(dir, "tools-instance.json"), JSON.stringify({ instance: "earlier", reattaches: true }));
    const w = worker(dir, [new Error("not connected"), null, "", known]);
    const kept = { instance: w.tools.id, reattaches: true };
    assert.deepEqual(await mark(dir), kept, "this worker's id at once, with the last answer");
    for (const read of ["failed", "empty", "without a version"]) { await w.ask(); assert.deepEqual(await mark(dir), kept, `a read that is ${read}`); }
    await w.ask();
    assert.deepEqual(await mark(dir), { instance: w.tools.id, ...(reattaches ? { reattaches } : {}) }, known);
    await w.ask(); assert.equal(w.asked(), 4, "a known answer isn't asked again");
  }
});

test("with no earlier answer an unknown version counts as an older Paseo", async t => {
  const dir = await tempDir(t, "tools-instance-"); const w = worker(dir, [null, "0.17.5"]);
  await w.ask(); assert.deepEqual(await mark(dir), { instance: w.tools.id });
  await w.ask(); assert.deepEqual(await mark(dir), { instance: w.tools.id, reattaches: true });
});

test("an answer that comes after the worker stopped doesn't replace the next worker's id", async t => {
  const dir = await tempDir(t, "tools-instance-"); const old = holder(dir);
  let answer!: (v: boolean) => void;
  const asking = old.ask(() => new Promise(done => { answer = done; }));
  old.stop(); const next = holder(dir);
  answer(true); await asking;
  assert.deepEqual(await mark(dir), { instance: next.id });
});

// only-the-lock-holder-names-the-instance: 2026-12-24, a second worker on a live folder replaced the live worker's id.
test("a worker without the lock writes neither its id nor what it learns of Paseo", async t => {
  const dir = await tempDir(t, "tools-instance-"); const live = holder(dir); const second = new ToolsInstance(dir);
  assert.deepEqual(await mark(dir), { instance: live.id });
  await second.ask(async () => true); assert.deepEqual(await mark(dir), { instance: live.id });
  // What it learned waits for the lock, and a worker that stopped meanwhile never takes the file.
  second.hold(); assert.deepEqual(await mark(dir), { instance: second.id, reattaches: true });
  const stopped = new ToolsInstance(dir); stopped.stop(); stopped.hold(); assert.deepEqual(await mark(dir), { instance: second.id, reattaches: true });
});

test("the last worker's answer is read when the lock is taken, not when the worker loads", async t => {
  const dir = await tempDir(t, "tools-instance-"); const live = holder(dir); const second = new ToolsInstance(dir);
  await live.ask(async () => true); second.hold();
  assert.deepEqual(await mark(dir), { instance: second.id, reattaches: true });
});
