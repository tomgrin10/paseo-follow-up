1283. **An agent's write never waits on a tick** (`an-agent-write-never-waits-on-a-tick`). An agent's own call (a task's
   status, a question, a brief) runs its store writes in the agent lane (`agentWrite`, `server/store.ts`), both ways it
   reaches a handler: the bridge's RPCs (`asked`) and the native tools (`invoke`, `index.server.ts`). Such a write
   commits even while an engine tick's `batch` holds its changes, as a click's does (invariant 1141), but its reply still
   comes after `onChanged`, because the agent's next step may read `scopes.json`. Writes stay one at a time, so a tick's
   half-done write is never seen; the tick's own writes and the worker's background ones are still held and commit once.
   2026-12-23, the developer: "make everything snappy and not laggy"; in the big test scene a 19 s tick held agents'
   task updates for up to 13 s. Guarded by `tests/store-agent-lane.test.ts`.
