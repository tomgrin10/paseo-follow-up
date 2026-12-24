import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hostVersionAtLeast, TOOLS_REATTACH_SINCE } from "../server/host-features";
import { ToolsInstance } from "../server/tools-instance";
import { tempDir } from "./support/store-temp-dir";

/** One worker's start in `dir`; `reads` are what the daemon answers, one per ask (an Error: the read fails). */
function worker(dir: string, reads: unknown[]) {
  const tools = new ToolsInstance(dir); let asked = 0;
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
  const dir = await tempDir(t, "tools-instance-"); const old = new ToolsInstance(dir);
  let answer!: (v: boolean) => void;
  const asking = old.ask(() => new Promise(done => { answer = done; }));
  old.stop(); const next = new ToolsInstance(dir);
  answer(true); await asking;
  assert.deepEqual(await mark(dir), { instance: next.id });
});

test("the worker asks at its start and with every hooks heartbeat", async () => {
  const source = await readFile("index.server.ts", "utf8");
  assert.match(source, /\n {2}askToolsReattach\(\);\n/);
  assert.match(source, /hookTimer = setInterval\(\(\) => \{[^\n]*agentHooks\.heartbeat\(\)[^\n]*askToolsReattach\(\);/);
});
