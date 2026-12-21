1145. **A reply never re-reads its own write** (`a-reply-never-re-reads-its-own-write`).
   A tool's reply is built from what its own write handed back (the record it stored, the key it registered, the id
   it updated), never by looking up again what the write may have moved, renamed or removed. A receipt that names an
   item the reply no longer holds answers with what it knows and never throws. Only an open task can refuse
   exclude_stack: a done or waived one goes to the audit with the PRs it waited on, or loses their refs, and no task
   is left naming an excluded PR (status invariant `no-task-waits-on-an-excluded-pr`). 2026-12-21, reported from a
   live workspace: a waived task refused exclude_stack, and the retry wrote the exclusion, then answered "Cannot read
   properties of undefined (reading 'name')" because the receipt looked the record up by the stack's slug while the
   write had named it after its PR keys. Guarded by `tests/exclude-stack-after-write.test.ts` (one test per bug, plus
   every workspace tool's receipt with its lists emptied).
