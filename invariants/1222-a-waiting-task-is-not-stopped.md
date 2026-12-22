1222. **A waiting task is not stopped** (`a-waiting-task-is-not-stopped`). A task nothing moves gets no wake, and is on
   no nothing-moves list, while its open PRs need nothing from their author (`waitsNow`: no failed or cancelled checks,
   no conflict, no review that asks for a fix, no PR closed unmerged, no draft under a task still "working", and none its
   agent merges itself (`whoMerges`) that could merge now; a PR not read yet counts as waiting), or while a waiting task's re-check date is one its agent chose (`recheckChosen`) and is
   still ahead. The default date, set on nearly every task, never counts. When the wait ends the task gets a full
   `stop_minutes` before its first wake. The main agent hears of a task in a list once per stop, and a short turn that
   leaves nothing behind is no new stop. The clock of invariant 984 is unchanged. 2026-12-22, from reading the first
   planned wakes one by one: nearly nine in ten were false, and almost all of those were one of these. Guarded by
   `tests/task-wakes.test.ts` ([docs/workspaces.md](docs/workspaces.md#tasks-obligations)).
