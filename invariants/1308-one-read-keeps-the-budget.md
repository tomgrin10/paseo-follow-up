1308. **One read keeps the budget** (`one-read-keeps-the-budget`). A read that takes a model takes a small part of the
   hour (`MODEL_CEILING`, invariant 203), however long the reply is. The guarded turn of a Claude Code that can't make
   a read itself only makes the call: it is offered the tool search and none of Claude Code's own tools, the other
   servers are off, and a reply over `RESULT_TOKENS` goes to a file that Follow-up reads itself (`SavedResults`,
   `server/source-hosts.ts`), while the turn runs, from that turn's own folder and only under the call's own tool. What
   Claude Code writes instead of a long reply is never the read's data: with no file the read fails and says so. A
   background read or listing also starts only with `STEP_AFTER_READ` left in the hour, so the job that reads its words
   isn't the one held. The limit is never raised for a read, and what a read spent is counted whole. 2026-12-24: a user
   reported single reads over the whole hourly budget. With a real Claude Code and an invented reply of 44,000
   characters one read went from 45,000-54,000 tokens to 1,300-3,900. Guarded by
   `tests/one-read-keeps-the-budget.test.ts` and `tests/source-hosts.test.ts`.
