982. **A stopped task wakes its owner** (`a-stopped-task-wakes-its-owner`). A working or waiting task that nothing has
   moved (`taskBacking` stopped, invariant 978) for `stop_minutes` (15) causes exactly one message to its lowest owner:
   the agent that started the idle leaf, or the leaf itself when it is the task's agent (`wakeLadder`). Nothing moving
   `escalate_minutes` (30) after that sends one more, one level up Paseo's `parentAgentId`, up to the main agent; then
   none for that stop. Never more than one open wake per task: a task that moves again keeps its ladder step until it
   has moved for `escalate_minutes`, so a woken agent's turn that leaves nothing behind goes on up, never back to the
   first wake. When a workspace has open tasks and nothing moves any of them, its main agent gets one list of those it
   hasn't heard of in their current stop, at most once per `nothing_moves_hours` (2), and that list is the main agent's
   step for each task it names. The words name the
   task, how long nothing moved it and its idle agent, and ask to pick it back up; they never tell an agent to halt.
   Ships as a dry run (`task_wakes.dry_run`, on): every wake is planned and logged to `task-wakes.jsonl`, nothing is
   sent, until the 24 h shadow is read. Switch: Settings → Agents → Keep tasks moving → Wake an agent whose task stopped
   (`enable_task_wakes`); thresholds and dry run: `set_agent_setting` `task_wakes`; `workspace_status` `wakes` shows
   each record (agent parity). 2026-12-16: 8 dead chains had an idle builder and nobody heard for 25 minutes to 2.4
   hours; a recheck or a trigger never woke an idle owner. Guarded by `tests/task-wakes.test.ts`.
