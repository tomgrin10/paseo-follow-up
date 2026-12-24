1270. **Runs of one checkout share its lock** (`runs-of-one-checkout-share-its-lock`). A lock that keeps two runs of one
   checkout from writing its files at once lives in that checkout's own git folder (`packLock`,
   `scripts/pack-lock.mjs`; a worktree has its own), never under `tmpdir()`: `harness-slot` gives each run a private
   TMPDIR, so a lock there is a different file for each run and holds nobody back. 2026-12-23: two screenshot runs of
   one checkout packed at once, and one's postpack deleted the generated files the other was packing. Guarded by
   `tests/pack-lock.test.ts`: two processes with different TMPDIRs take the same lock and wait for each other, and no
   script keeps a lock under `tmpdir()`.
