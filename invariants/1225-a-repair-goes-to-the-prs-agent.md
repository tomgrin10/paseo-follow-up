1225. **A repair goes to the PR's own agent** (`a-repair-goes-to-the-prs-agent`). What Auto-send would send the main
   agent about a PR goes to that PR's own agent, wherever it runs: the working agent of the one open handed-off task
   whose agents (it, or one linked to the task) registered the PR. A task that only lists the PR may just wait for it,
   so that is never enough, and two tasks with different agents leave it with the main agent. One try per condition:
   what is still open on a GitHub read newer than the agent's turn is the main agent's from then on, and no condition is
   ever with both. An agent that is archived, gone, failed, not in use lately or unreadable gets none, and one that
   becomes so hands it back at once. Everything Auto-send wouldn't send by itself (off, a hold, the backlog, a repair
   set to stay with the developer, a developer's Send) is the main agent's as before. It waits for the agent's own turn
   and jobs, and counts in Auto-send's turns at once and hourly pace. 2026-12-22: "Repairs to the agent that owns the
   PR … an archived or missing agent always falls back to the main agent" (the approved design); before, only for a
   coordinator with a workspace of its own, which most agents don't have. Guarded by `tests/owner-repairs.test.ts`
   ([docs/workspaces.md](docs/workspaces.md#tasks-obligations)).
