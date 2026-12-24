import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tempDir } from "./support/store-temp-dir";

// runs-of-one-checkout-share-its-lock: harness-slot gives every run a private TMPDIR, so a lock under tmpdir() is a
// different file for each run, and two screenshot runs of one checkout packed over each other.
const helper = resolve("scripts/pack-lock.mjs");
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: ["ignore", "pipe", "ignore"] });
/** The lock a run with this TMPDIR takes, asked in a process of its own as each run is. */
const lockOf = (checkout: string, tmp: string) => execFileSync(process.execPath, ["--input-type=module", "-e", `import { packLock } from ${JSON.stringify(helper)}; process.stdout.write(packLock());`],
  { cwd: checkout, encoding: "utf8", env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp } });

test("runs-of-one-checkout-share-its-lock: two runs with different TMPDIRs take the same lock, a worktree its own", async t => {
  const root = realpathSync(await tempDir(t, "follow-pack-lock-"));
  const [repo, tree, copy, one, two] = ["repo", "tree", "copy", "tmp-1", "tmp-2"].map(name => join(root, name)) as [string, string, string, string, string];
  for (const dir of [repo, copy, one, two]) mkdirSync(dir);
  git(repo, "init", "-q"); git(repo, "commit", "-q", "--allow-empty", "-m", "start"); git(repo, "worktree", "add", "-q", tree);

  const locks = [repo, tree].map(checkout => {
    const [first, second] = [lockOf(checkout, one), lockOf(checkout, two)];
    assert.equal(first, second, "the same lock whatever TMPDIR is");
    return first;
  });
  assert.equal(dirname(locks[0]!), join(repo, ".git"));
  assert.notEqual(locks[1], locks[0], "another worktree packs its own files, so it never waits for this one");
  // A copy without git: nothing above the temp folder is a repository.
  assert.equal(lockOf(copy, one), join(copy, "node_modules", "follow-up-pack.lock"));
  assert.equal(git(tree, "status", "--porcelain").toString(), "", "the lock never shows up as a change");

  // The first run holds it: the second can't take it until the first ends.
  const holder = spawn("flock", [lockOf(tree, one), "sh", "-c", "echo held; cat"], { stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => { holder.kill("SIGKILL"); });
  await once(holder.stdout, "data");
  const take = () => spawnSync("flock", ["--nonblock", lockOf(tree, two), "true"]).status;
  assert.equal(take(), 1, "the second run waits");
  const ended = once(holder, "close");
  holder.stdin.end();
  await ended;
  assert.equal(take(), 0, "and goes once the first is done");
});

test("runs-of-one-checkout-share-its-lock: the screenshot harness packs under it, and no script keeps a lock under tmpdir()", () => {
  assert.match(readFileSync("scripts/screenshots.mjs", "utf8"), /exec\("flock", \[packLock\(\), "npm", "pack"/);
  const bad = readdirSync("scripts", { recursive: true, encoding: "utf8" }).filter(f => /\.(mjs|cjs|ts|sh)$/.test(f))
    .flatMap(f => readFileSync(join("scripts", f), "utf8").split("\n").flatMap((line, i) => /(tmpdir\(\)|TMPDIR).*\.lock\b/.test(line) && !/^\s*(\/\/|\*|#)/.test(line) ? [`scripts/${f}:${i + 1}`] : []));
  assert.deepEqual(bad, [], "a lock under tmpdir() is private to one harness-slot run; keep it with what it guards (scripts/pack-lock.mjs)");
});
