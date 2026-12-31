1688. **An answer by voice allows no step.** (`a-spoken-answer-allows-nothing`) The call that brings it proves nothing, so the
   voice plugin is asked back about exactly this answer, each time anew; no answer and "no" record nothing. It is recorded
   as `VOICE` (`shared/actor.ts`), never as the developer, so nothing that asks for their word or their press takes it
   for one. Only an ask whose answer just goes to its agent is read out (`spokenWay` in `shared/spoken-decisions.ts`):
   every field of a question says there what it means, so a new one doesn't compile until it does, and an unknown one
   keeps the ask out. The mark covers all that was read out and is compared in the write that records
   (`server/spoken-decisions.ts`); the same receipt again records nothing new. Guarded by
   `tests/spoken-decisions.test.ts` and `tests/spoken-decisions-worker.test.ts`.
