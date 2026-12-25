252. **A person part leaves with its task** (`a-person-part-leaves-with-its-task`). `personPart` (`shared/send-decision.ts`)
   is the one reading of a part only a person can move: it is null once the task's condition is gone (`taskGone`, the
   same conditions `server/tasks.ts` `tasksFor` yields a task by, shared as `repairable`, `reviewAsks`, `addedChecks`
   and `mergedParent`), so Needs you, the Home line and counts, the next message and its review count all drop it
   together. Unknown is not gone: a PR GitHub didn't answer for keeps it. Each pass records the gone task on the answer
   (`Batch.partGone`, `settleGoneParts`, run with `settleMoot`), so a condition that comes back is new work without the
   old part. `waitingOn` is only for a person, never an agent or a report; an explicit empty `waitingOn` takes a part
   back, and an agent still in progress may restate or clear it on the batch it already answered. 2026-12-04, 2.7.0-beta.2:
   two conflict repairs acknowledged with `waitingOn` still read "Part of #N waits on a person" hours after the conflicts
   were fixed. Guarded by `tests/person-part-leaves.test.ts` and the status invariant of the same id.
   252.1. **A person wait ends with its PR** (`a-person-wait-ends-with-its-pr`). What an agent parked on a person comes back
   once when a PR its answer names merges or closes after the message went out, and says why (`endWaits`,
   `shared/person-wait.ts`, before the pass decides what is held). A failed check held human-only with no open PR named
   gets one look again after 4 hours, unless it came back before. The end is latched per task on the answer
   (`Batch.holdEnded`), so `personHeld` and `personPart` agree for every reader and sender, and the same answer again
   parks it for good. 2026-12-24: two red checks waited for another PR's approval; it merged, they stayed red, and the
   developer had to tell the agent. Guarded by `tests/person-wait-ends.test.ts`.
