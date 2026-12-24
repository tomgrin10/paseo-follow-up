import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// Node gives a child a socket as stdin. `bash -c` takes that for a remote login when SHLVL is unset or 0, and reads the
// developer's ~/.bashrc, which can put their own tools before a test's fakes. 2026-12-24: a test's fake gh was passed over
// that way, and the real one asked GitHub, with the developer's token, to start a workflow. `--norc` reads no profile.
const CALL = /["'`](?:\/bin\/|\/usr\/bin\/)?bash["'`]\s*,\s*\[([^\]]*)\]/g;
const LITERAL = /\s*(["'`])([^"'`]*)\1\s*(?:,|$)/y;

/** Whether bash's own options, the literals before the command string, hold a `c` and no `--norc`. What follows is the script's. */
function readsProfileWith(args: string) {
  let command = false;
  LITERAL.lastIndex = 0;
  for (let m = LITERAL.exec(args); m && /^[-+]./.test(m[2]!); m = LITERAL.exec(args)) {
    const option = m[2]!;
    if (option === "--norc") return false;
    if (option.startsWith("--")) continue;
    if (option.startsWith("-") && option.includes("c")) command = true;
    if (/o/i.test(option)) LITERAL.exec(args); // -o and -O take the next word: `-eo pipefail`
  }
  return command;
}
const readsProfile = (source: string) => [...source.matchAll(CALL)].map(m => m[1]!).filter(readsProfileWith);

test("no test starts `bash -c` without --norc", async () => {
  for (const args of [`"-e", "-c", script`, `\n  '-ec', script`, `"-ce", script`, `"-eo", "pipefail", "-c", script`, `"--noprofile", "-c", script`, `"-c", script, "--norc"`, `"-c", "run --norc", "--norc"`]) {
    assert.equal(readsProfile(`spawnSync("bash", [${args}])`).length, 1, args);
  }
  assert.equal(readsProfile("spawn('/bin/bash', ['-c', script])").length, 1);
  for (const args of [`"--norc", "-c", script`, `"--norc", "-ce", script`, `"--norc", "-eo", "pipefail", "-c", script`, `HELPER`, `HELPER, "-c"`, `"helper.sh", "-c", value`, `"-n"`]) {
    assert.equal(readsProfile(`spawnSync("bash", [${args}])`).length, 0, args);
  }
  const found: string[] = [];
  for (const file of await readdir("tests", { recursive: true })) {
    if (!/\.(ts|tsx|mjs)$/.test(file) || file === "bash-reads-no-profile.test.ts") continue;
    if (readsProfile(await readFile(join("tests", file), "utf8")).length) found.push(file);
  }
  assert.deepEqual(found, []);
});
