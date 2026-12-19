1057. **A scene reads settled history from the whole record** (`a-scene-reads-settled-history-whole`). A screenshot
   scene that waits for a batch's settled fields (`movedOn`, `settledAt`) reads its workspace with `follow.get`, never
   `follow.list`: the list is lite (invariant 900, `a-list-carries-live-work`) and drops a batch once it settles, so a
   wait for the settled state through it can never pass. 2026-12-18: batch-churn timed out at seeding on "the blocked
   answer moved on" in every run after the list went lite, though the daemon's state held `movedOn: changed`; not one
   of its shots ran. Guarded by `tests/screenshot-settled-reads.test.ts`.
