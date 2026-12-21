1141. **A developer write never waits on a tick** (`a-developer-write-never-waits-on-a-tick`). A client RPC (the
   developer's click, `asked` in `index.server.ts`) runs its store writes in the developer lane (`developerWrite`,
   `server/store.ts`). Such a write commits even while an engine tick's `batch` holds its changes, so `onChanged` (scopes.json
   and the feeds every surface draws from) runs for it at once, not when the tick ends (up to `MAX_HOLD_MS`). Its caller
   gets the value as soon as the write is applied; the fan-out runs next in the queue, before any later write. A tick a
   handler starts leaves the lane (`batch` runs outside it), so its own writes still commit once, and agents' calls and
   the engine keep the old order (the reply after `onChanged`). 2026-12-21, the developer: "I want follow-up to feel
   snappy, not stuck"; the audit's harness showed Mark important waiting 8 to 10 s for a tick reading a slow GitHub,
   105 ms with the lane. Guarded by `tests/store-developer-lane.test.ts`; `--only snappy`'s `tick` steps measure it.
