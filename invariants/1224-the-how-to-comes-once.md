1224. **The how-to comes once** (`the-how-to-comes-once`). When a second agent a workspace's main agent started is at
   work, that main agent gets one short text on running agents, once: after its next tool call or with its next prompt
   (the hook), or in its next Follow-up tool result where no hook runs. One receipt, `hook-state/how-to-<agent>.json`,
   holds across restarts and between the two ways. It starts no turn and reads only the directory's rows, when an agent
   another agent started begins a turn. It says only what is true now: an agent is asked to message only when it needs
   an answer while task updates are heard (invariant 1217, live) and hand-offs link their task, never before. The
   developer's own instructions win, and nothing is said while Coordination tips is off. 2026-12-22: it replaces the two
   tips sized by open tasks (`coordination-tips-say-it-once`), which sent a main agent with many small tasks to start
   coordinators. Guarded by `tests/how-to.test.ts` ([docs/workspaces.md](docs/workspaces.md#tasks-obligations)).
