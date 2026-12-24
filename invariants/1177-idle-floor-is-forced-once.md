1177. **Every run's idle floor is forced once, last, from outside** (`idle-floor-is-forced-once`). The worker's idle RSS is
   a sawtooth, so an idle median reads one phase of it, and the floor after a natural full collection is missing from over
   half of the readings (2026-12-21: 76 of 128 had none in their window). So `scale-check` asks the worker for one full
   collection, the one it runs on itself after a burst (`server/memory.ts` `compactHeap`), and reads the floor it leaves:
   the median of `FLOOR_SAMPLES` samples from `FLOOR_SETTLE_MS` after it (`forcedFloor`). No per-run budget
   reads it; the paired probe (invariant 1259) and scale-drift (invariant 404) do. The idle median and its 250 MB gate stay as they were.
   It is asked for after every other number of that worker is read (idle, peak, CPU, requests, the memory map); the later
   cold starts are new processes. The trigger is a preload in the test harness (`scripts/scale-forced-gc.cjs`), never
   shipped code, so a paired probe gets a floor from an older tree too. SIGUSR2 kills a process with no handler, so only a
   worker whose handler says it is ready is signalled. A floor that couldn't be read is `null` with its reason
   (`forcedFloorWhy`), never the natural floor, the median or an older answer; `scale-readings` prints it apart from the
   natural floor. Samples are taken until `FLOOR_SAMPLES` lie past `FLOOR_SETTLE_MS` (`floorSamples`, at most
   `FLOOR_MAX_TRIES`): a timer can fire a millisecond early, and taking exactly four then lost the reading, and with it a
   whole probe pair. With too few, the scale-diag line gives each sample's time after the collection
   (`forcedFloorSamples`). A floor misses more short-lived garbage: the idle median still shows that.
   `scale-readings` also prints the share of late readings (`lateShare`), which read higher on the same tree, so a change
   that only moves runs from early to late is seen. Guarded by `tests/scale-forced-floor.test.ts`.
