1243. **Where every PR needs the label, each gets it, the lowest first** (`every-pr-gets-the-label-lowest-first`). A merge
   queue that knows nothing of stacks takes one PR at a time. Only the developer's setting says a repository has one
   (`every`), never detection. A join then labels each PR its button counted, bottom first, so a write that fails leaves no
   labelled PR over one without; the result names those that got it. A PR reads as queued only by its own label, never
   through one above it. Remove from merge queue takes the labelled PRs stacked on it out too, says how many, and Undo after
   a join takes out every PR it put in: each is tried once, the top first, and one that fails stops none of the others. 2026-12-22, the design the developer approved. Guarded by `tests/label-queue.test.ts`.
