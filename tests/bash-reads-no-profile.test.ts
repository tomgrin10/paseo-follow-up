import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// Node gives a child a socket as stdin. `bash -c` takes that for a remote login when SHLVL is unset or 0, and reads the
// developer's ~/.bashrc, which can put their own tools before a test's fakes. 2026-12-24: a test's fake gh was passed over
// that way, and the real one asked GitHub, with the developer's token, to start a workflow. `--norc` reads no profile.
const CALL = /["'`](?:\/bin\/|\/usr\/bin\/)?bash["'`]\s*,\s*\[([^\]]*)\]/g;
const readsProfile = (source: string) => [...source.matchAll(CALL)].map(m => m[1]!).filter(args => /["'`]-\w*c["'`]/.test(args) && !/["'`]--norc["'`]/.test(args));

test("no test starts `bash -c` without --norc", async () => {
  assert.equal(readsProfile('spawnSync("bash", ["-e", "-c", script])').length, 1);
  assert.equal(readsProfile("spawn('/bin/bash', [\n  '-ec', script])").length, 1);
  assert.equal(readsProfile('spawn("bash", ["--norc", "-c", x]); spawn("bash", [HELPER]); spawn("bash", ["-n"])').length, 0);
  const found: string[] = [];
  for (const file of await readdir("tests", { recursive: true })) {
    if (!/\.(ts|tsx|mjs)$/.test(file) || file === "bash-reads-no-profile.test.ts") continue;
    if (readsProfile(await readFile(join("tests", file), "utf8")).length) found.push(file);
  }
  assert.deepEqual(found, []);
});
