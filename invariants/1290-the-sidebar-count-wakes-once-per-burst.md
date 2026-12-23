1290. **The sidebar's count wakes once per burst** (`the-sidebar-count-wakes-once-per-burst`). Follow-up's sidebar row and the
   Catch up row show one number that is read from Home's whole model, and they are always mounted. The first change after
   a quiet moment wakes the count at once; the changes that follow within 250 ms share one wake (`client/count-pace.ts`).
   What the developer does never waits: the stores that draw a click before its reply (answers, patches, removals, the
   inbox's own writes) call `countNow`, and a new one does too. Only the waking is paced, never the data: a reader sees
   the stores as they are, so an open Home shares the same model (invariant 141). The number is read in a component of its
   own (`useSidebarNeeds`), because Paseo draws the row again on many changes. Home, Catch up and the sidebar view follow
   every change.
   2026-12-23, the developer: "make everything snappy and not laggy". On a big install each change built the model again,
   about 20 ms, while a chat was scrolling. Guarded by `tests/sidebar-count-pace.test.ts` (at most 4 models for 20
   changes, with the row drawn again after each; a click shows in its own frame).
