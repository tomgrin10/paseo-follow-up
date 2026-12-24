324. **A morning is one read** (`a-morning-is-one-read`). On the agent reader, reads asked within `ROUND_GATHER_MS` of
   each other gather into one run of each agent CLI (`AgentReader.read`, `runHost`, `server/source-hosts.ts`), with no
   model (a-read-needs-no-model); a Claude Code too old for that makes them in one `source-read` turn, whose grant is
   ToolSearch plus every planned tool, the servers their union. Each caller still gets its own call's result (and its own entry
   in the `READ_REUSE_MS` cache); the same call twice in a round is made once. The worker's loop starts the morning
   round's parts together (the sweep, the sources check, Compass's read, the daily message's chat read), and the sweep
   reads every queue state side by side, so a usual morning (one page per state) is one run. 2026-12-08 (#615's
   review): one turn per read made the morning ~7 turns for the Linear sweep alone. Guarded by
   `tests/source-hosts.test.ts` (a fake `claude` counting turns: Linear's 3 states, chat and calendar in one).
