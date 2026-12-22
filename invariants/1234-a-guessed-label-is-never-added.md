1234. **A label merges only when nothing is guessed** (`a-guessed-label-is-never-added`). Some repositories merge by a
   label: a person puts it on a stack's top PR, and an app, the only one main takes pushes from, lands the stack. Follow-up
   joins such a queue ("Add 3 to merge queue": one label, on the top PR) only with the developer's own setting, or when the
   repository shows the label beyond doubt: the app that owns main is known, it keeps one check on what it landed, and
   exactly one label, put on by people and saying in its name or description that it merges, covers every one of at least
   five landed stacks (`detectQueue`, `server/label-queues.ts`). That is read again every week, and a label the repository
   no longer has is never added. Anything less reads as "Merges another way here" with Set merge queue…, where the likely
   labels are listed; Merge, Auto-merge and Fast-track are refused there before any write. GitHub calls every PR in such a
   repository blocked, so its verdict holds nothing; only a draft, a conflict, a failed check, requested changes or a merged
   base do. A PR not approved yet may join (the queue waits), in Auto-merge's place; the Needs-you ask still comes only when
   the whole stack under it is approved. **The queue's own check is never one of the PR's checks** (`splitQueueCheck`): its
   title is the PR's line, as the queue wrote it, linked to its page, and no count, required check, Ready to merge or
   `wait_for_checks` reads it, whatever its state. In a stack only the top PR has the label; the ones under it read as
   queued through it (`queueAbove`), the ones above don't. Undo and Remove from merge queue take that one label off.
   2026-12-22, the developer: the Pull requests list should be enough to merge from, and "a PR may be added before it is
   approved, in Auto-merge's place on a waiting PR". Guarded by `tests/label-queue.test.ts`.
