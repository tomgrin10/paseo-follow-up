1343. **Only the lock's holder names the instance.** (`only-the-lock-holder-names-the-instance`) `tools-instance.json`
   says which worker the running agents' tools belong to, so only the worker that holds `worker.lock` writes it: its id,
   and whether this Paseo gives the tools back (`reattaches`). A second worker on the same folder changes nothing in the
   file until it has the lock, and never does if it stops first. A session a worker opens waits for that worker's
   start-up, the lock included, so it is never recorded under an id the file doesn't have yet. 2026-12-24: a test
   started a worker on a live folder. It never got the lock, but every worker wrote its id at load, before asking for
   it, so the live worker's agents were told their tools were gone. Guarded by `tests/tools-instance-lock.test.ts` (the
   real worker, on a folder another process holds, then given the lock) and `tests/tools-instance.test.ts`.
