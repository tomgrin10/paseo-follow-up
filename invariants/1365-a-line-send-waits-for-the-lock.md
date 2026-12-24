1365. **A send on a chat line waits for the lock.** (`a-line-send-waits-for-the-lock`) `telegram_send` and `slack_send`
   build their line's inbound side, which loads the line's saved messages and goes on with them. Until this worker holds
   `worker.lock` those belong to the previous worker, so both calls ask `requireReady` first, like the other calls that
   act: they are refused with "Waiting for the previous Follow-up worker to exit", and nothing is built or read. It
   matters only when Paseo stopped unexpectedly and its old worker is still going away; on a reload Paseo waits for that
   one itself. Guarded by `tests/line-sends-wait-for-the-lock.test.ts` (the real worker, on a folder another process
   holds, then given the lock).
