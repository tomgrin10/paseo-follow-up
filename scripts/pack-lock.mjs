// The lock two `npm pack`s of one checkout share (runs-of-one-checkout-share-its-lock). It lives in the checkout's own git
// folder (a worktree has its own), never under tmpdir(): harness-slot gives every run a private TMPDIR, so a lock there
// is a different file for each run and holds nobody back.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** The file to `flock` around an `npm pack` of `checkout`. */
export function packLock(checkout = process.cwd()) {
  let dir;
  try {
    dir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    dir = join(checkout, "node_modules"); // a copy without git: never packed, never committed
    mkdirSync(dir, { recursive: true });
  }
  return join(dir, "follow-up-pack.lock");
}
