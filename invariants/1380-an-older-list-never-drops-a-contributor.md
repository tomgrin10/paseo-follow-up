1380. **An older list never drops a contributor** (`an-older-list-never-drops-a-contributor`). A root agent that isn't main
   becomes a contributor when its session opens, but a scan replaces the workspace's contributors from Paseo's agent
   list, and that list can be older: asked for before the open and applied after it, or remembered by the directory for
   up to a minute (ten when nothing marked it dirty), since detaching an agent from its parent sends no event. A list
   asked for before the join therefore can't take the agent off, and a scan on an older list never overrules one already
   applied from a newer list. The list's own request dates it, not the events and single-agent reads that patch its
   rows. The first list asked for after the join decides, and nothing something else took off is brought back. Joins are
   in memory only and go once a newer list was applied, or the agent is archived or gone (`contributorsBy` in
   `server/directory.ts`). 2026-12-24: a helper that was detached and reopened had one Follow-up call refused ("expected
   main agent") and the next one accepted half a minute later. Guarded by
   `tests/contributor-kept-over-an-older-list.test.ts`.
