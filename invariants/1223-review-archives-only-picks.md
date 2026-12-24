1223. **The archive review archives only what the developer picked** (`review-archives-only-picks`). The weekly
   archive review archives a workspace only from a pick the developer made on its card, recorded by the worker in
   the card's own RPC (`follow.archive-review-pick`). That RPC is outside the handler map every agent route runs
   from, so no tool, bridge, `run_action` or approval reaches it. A run's end, a tick, a timeout, a restart, Keep,
   or closing the card archives nothing; a pick a restart cut short is not carried on, its row says so, and the
   stopped worker archives nothing either, whatever read it was in: it asks again right before Paseo's archive. Archive N
   proven picks exactly the Proven rows on screen in its confirm; a Can't prove row is picked alone; a loose end
   can't be picked, on the card or in the worker. `archive_review_act archive` tries again only a workspace with a
   recorded pick and marks any other suggested; a confirmed plan is not proof of a pick. 2026-12-22, the brief and
   the approved plan for the developer: "Nothing is archived except what the developer picked", and "don't infer the
   developer from a missing agent actor". Guarded by `tests/archive-review.test.ts` and
   `tests/archive-on-click.test.ts`.
