1276. **Decisions never merge unsaid** (`decisions-never-merge-unsaid`). Two asks are one only when they are about the
   same thing, not when they merely read alike. They stay apart when each names something the other doesn't (an issue
   key, a number, a repo, a path) or when a word or two is swapped (`asksApart`, `shared/questions.ts`), and words
   count in every script. The decisions of one `needs_you` call merge only when one is given twice, word for word.
   Whatever is read as an open question or replaces one is named in the reply (`mergedDecisionsNote`), beside every
   other note. A word or two swapped alone never brings back a dismissed question, and beside an open one the reply
   names it (`findNearMatch`), since only the agent knows if they are one. When in doubt they stay apart: two cards cost a click, a merged one loses a decision. 2026-12-23: one
   card asked to start a workspace for each of two issues, and the second never reached the developer or was mentioned
   to the agent. Guarded by `tests/decisions-never-merge-unsaid.test.ts`.
