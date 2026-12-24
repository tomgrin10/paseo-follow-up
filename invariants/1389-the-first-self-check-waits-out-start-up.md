1389. **The first self-check waits out start-up.** (`the-first-self-check-waits-out-start-up`). The worker's status
   self-check (`server/status-check.ts`) only writes a diagnostics log, so it never adds to start-up's memory peak: a
   workspace's first check waits until the worker is `FIRST_CHECK_AFTER_MS` (3 minutes) old, then at most
   `FIRST_CHECKS_PER_TICK` first checks run per tick, a nudge's pass included. None is dropped or starved: each full tick
   hands over every active workspace, changed or not, and one already checked takes no room. After its first check a
   workspace is checked on change and on the `STATUS_SWEEP_MS` sweep, as before. 2026-12-24: the first pass checked all
   140 workspaces of the scale check at once, about 180 of the 690 MB allocated in the first 12 s. Guarded by
   `tests/status-check.test.ts`.
