1358. **Nothing from before the lock is kept** (`nothing-from-before-the-lock-is-kept`). While a new worker waits for the
   previous one's lock (invariant 37), that one may still save. Until the lock is held, `Store` (`server/store.ts`) answers
   a read from the file (parsed once per save) and keeps nothing past the lock, a read that lands after the lock is read again, and a change is refused, never
   accepted and lost. The worker says so as it makes its store (`awaitLock`); `lock()` does for any other, after saving what
   that store had accepted. A store that is never locked (tools, tests) is as before. 2026-12-24: calls answered during the
   wait left an older state in memory, and the new worker's first write put it back over the previous worker's last save.
   Guarded by `tests/store-before-its-lock.test.ts`.
