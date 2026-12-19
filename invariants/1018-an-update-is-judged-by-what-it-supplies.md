1018. **An update is judged by what it supplies** (`an-update-is-judged-by-what-it-supplies`). A task write is refused
   as PR lifecycle only (approve, merge, deploy belong in Pull requests) only for a title the write brings: a new
   task's, or a changed one (`lifecycleWrite`, `shared/follow-up.ts`). An update by id that keeps its title
   (`title-kept-by-id`, or passes the stored one back) and changes only status, evidence, recheck or afterPrs is never
   refused for it; both `update_obligation` and the developer's task edit use the one helper. 2026-12-17, a live
   report: a task titled like "Merge gate: ..." refused every update by id, even status only, so it could never be
   re-dated or closed and quiet hand-off nudges kept firing for it. Guarded by
   `tests/update-by-id-supplied-fields.test.ts` (one test per supplied-field case, plus the refusals that stay).
