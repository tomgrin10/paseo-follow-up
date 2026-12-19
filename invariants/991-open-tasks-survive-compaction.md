991. **Open tasks survive a compaction** (`open-tasks-survive-compaction`). Around an agent's compaction, another
   plugin (Smart Session) gets the agent's open work in one small, read-only call, `follow.agent-open-work`
   (`shared/agent-open-work.ts`): the open tasks it owns (`workingAgentId`), is linked to (`linked`), or holds as its
   workspace's main agent when nobody else owns them, in tracked workspaces, live work first, at most 12 with titles
   cut to 80 characters and the rest as `more`; and the developer turns still without a task or an answer (the hook's
   `hook-state/dispositions-<agent>.json`, at most 8), only while `turn-dispositions` is on and out of its dry run
   (`turnsGoOut`): until the shadow picks a rule, nothing that line flags reaches an agent this way either. Smart Session adds the
   tasks to its post-compaction note and names the turns in its `request_compaction` reply, as advice. The read never
   writes, sends or wakes anything. 2026-12-16 (long-agents redesign, cause 11): "The ledger is the source of truth;
   the summary is a cache." Guarded by `tests/agent-open-work.test.ts`.
