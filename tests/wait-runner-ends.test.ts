import test from "node:test";
import assert from "node:assert/strict";
import { closeSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { rm, fileTempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

/**
 * Invariant 1254, a-job-runner-always-ends. A user's background job left a 69 GB log: the runner (2.8.1) waited again for
 * as long as `kill -0` found the job's pid, so a live pid that `wait` refuses made it loop flat out, one error a pass.
 * These run the shipped runner itself, under each shell a host's `sh` can be.
 */
const RUNNER = readFileSync(new URL("../server/wait-runner.sh", import.meta.url), "utf8");
const SHELLS = ["sh", "bash"];
const LOG_LIMIT = 4096;
const skip = spawnSync("sh", ["-c", "command -v timeout"]).status === 0 ? false : "needs timeout(1), the only path that waits";

async function start(shell: string, runner: string, command: string) {
  const directory = fileTempDir("follow-runner-ends-");
  const job = join(directory, "job"); await mkdir(job);
  writeFileSync(join(job, "timeout"), "60"); writeFileSync(join(directory, "run-job.sh"), runner);
  const log = join(directory, "output.log"); const fd = openSync(log, "w");
  const child = spawn(shell, [join(directory, "run-job.sh"), job, directory, command], { stdio: ["ignore", fd, fd], detached: true });
  closeSync(fd);
  let ended = false; child.once("exit", () => { ended = true; });
  return {
    child, directory, size: () => statSync(log).size,
    /** The runner's receipt once it ended. A runner that spins fails here on its log, long before the hang guard. */
    async receipt() {
      await until(() => { assert.ok(statSync(log).size < LOG_LIMIT, `the runner's log grew past ${LOG_LIMIT} bytes`); return ended; }, "the runner ends");
      assert.ok(statSync(log).size < LOG_LIMIT, `the log is small: ${readFileSync(log, "utf8").slice(0, 300)}`);
      return JSON.parse(await readFile(join(job, "result.json"), "utf8")) as { exitCode: number; timedOut?: boolean };
    },
    async close() { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* ended */ } await rm(directory, { recursive: true, force: true }); },
  };
}

for (const shell of SHELLS) {
  test(`a-job-runner-always-ends: a live pid that isn't the runner's child ends the wait (${shell})`, { skip }, async () => {
    // Another live process stands in for the job's pid: `kill -0` finds it, `wait` refuses it.
    const other = spawn("sleep", ["60"], { stdio: "ignore" });
    const foreign = RUNNER.replace("job_pid=$!", `job_pid=${other.pid}`);
    assert.notEqual(foreign, RUNNER, "the runner takes the job's pid from $!");
    const run = await start(shell, foreign, "true");
    try {
      assert.deepEqual(await run.receipt(), { exitCode: 127 });
      assert.equal(other.exitCode, null, "the other process was alive throughout and is left alone");
    } finally { other.kill("SIGKILL"); await run.close(); }
  });

  test(`a-job-runner-always-ends: signals that keep landing during the wait don't make it spin (${shell})`, { skip }, async () => {
    // The job ignores the stop for a moment, so the signals land on a wait in progress, then as it ends.
    const run = await start(shell, RUNNER, `trap '' TERM INT HUP; : > ready; sleep 1; exit 3`);
    const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const; let sent = 0;
    let timer: NodeJS.Timeout | undefined;
    try {
      await until(() => { try { return statSync(join(run.directory, "ready")).isFile(); } catch { return false; } }, "the job starts");
      timer = setInterval(() => { try { process.kill(run.child.pid!, signals[sent++ % 3]); } catch { /* ended */ } }, 20);
      const receipt = await run.receipt();
      assert.ok(sent > 5, `${sent} signals landed`);
      // The job's own exit; some timeout(1) versions report 124 once signalled, which the runner records as a stop.
      assert.ok([3, 143].includes(receipt.exitCode), `exit ${receipt.exitCode}`);
      assert.equal(receipt.timedOut, undefined);
    } finally { clearInterval(timer); await run.close(); }
  });
}
