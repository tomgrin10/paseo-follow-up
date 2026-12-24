// A test's `bash -c` never reads ~/.bashrc. 2026-12-24: tests/judge-every-probe.test.ts put a stand-in gh first on PATH,
// but bash also reads ~/.bashrc for `-c` when SHLVL is 0 or unset and stdin is a socket, which is what Node's "pipe" is
// (it takes that for a remote shell). A ~/.bashrc that puts its own folder first then ran the real gh. `--norc` stops it.
// `sh` reads no rc file for `-c`, so it needs nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

const root = join(import.meta.dirname, "..");
/** Calls that start bash (or a shell named by a `shell` variable) with a command string, without --norc or as a login shell. */
function readsRc(source: string): string[] {
  return [...source.matchAll(/\w\(\s*(?:["'`](?:\/[\w/]+\/)?bash["'`]|shell)\s*,\s*\[([^\]]*)/g)]
    .filter(([, args]) => /["']-[a-z]*c["']/.test(args!))
    .filter(([, args]) => !/["']--norc["']/.test(args!) || /["']-[a-z]*l[a-z]*["']/.test(args!))
    .map(m => m[0]);
}

test("a test or script that runs `bash -c` passes --norc, so ~/.bashrc can't put the real tools back on PATH", () => {
  const files = ["tests", "scripts"].flatMap(dir => (readdirSync(join(root, dir), { recursive: true }) as string[])
    .filter(f => /\.(ts|tsx|mts|mjs|cjs|js)$/.test(f) && !f.includes("node_modules") && f !== basename(import.meta.filename)).map(f => join(dir, f)));
  assert.ok(files.includes("tests/judge-every-probe.test.ts"), "found the tests");
  assert.deepEqual(files.flatMap(f => readsRc(readFileSync(join(root, f), "utf8")).map(call => `${f}: ${call}`)), [], 'add "--norc" before "-c"');
});
test("the check sees each way to write it", () => {
  for (const bad of [`spawn("bash", ["-c", x])`, `spawnSync('bash', ['-e', '-c', x])`, `exec("/bin/bash", [\n  "-ec", x])`, `spawn(shell, ["-c", x])`, `spawn("bash", ["--norc", "-lc", x])`]) assert.equal(readsRc(bad).length, 1, bad);
  for (const ok of [`spawn("bash", ["--norc", "-c", x])`, `spawn("sh", ["-c", x])`, `spawnSync("bash", ["-n"])`, `spawnSync("bash", [HELPER])`]) assert.deepEqual(readsRc(ok), [], ok);
});
