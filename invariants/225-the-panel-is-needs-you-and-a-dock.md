225. **The narrow view's header and dock** (`the-panel-is-needs-you-and-a-dock`). In the new view on a narrow surface
   (the side panel, a phone), the header is two short lines whose status keeps every number ("3/20 merged") and puts
   what waits first, then the dock: five tiles in two rows in the index's order (Resources, Cards; Agents,
   PRs, Tasks; `dockTiles`, `shared/view-r.ts`, invariant 272) that never move, appear or drop with a count; the count
   and the most urgent state change in place. Resources is the one exception: with nothing pinned it reads "Resources ·
   2 found", muted, still first; with nothing pinned or found there is no Resources tile. A tile never cuts its name, count or
   status: a row whose one-line words (measured) don't fit its width puts each status on a second line under the
   name and count, wrapping rather than cut (`dockOneLine`); a row that fits stays one line (a wide side panel, a
   phone's Resources · Cards). Guarded on the phone (360, 390, 412 px) and the side panel (1440 and wider) by
   `dock words cut` in the view-r-panel renders. The dock sits above the board, inside the window. A tile opens its
   list in the board's place under the view's one plain Back (invariant 270); a stack row opens its PRs in place and an
   agent row has its own Open chat. The tab's index shows at most 5 rows a section (`capRows`: the 4 first and "Show
   all N", which opens the whole list in the reader; invariant 271).
   **Under the dock, invariant 343 owns the body:** the Overview's board in one column, with Needs you as one card
   when there are asks, the Overview's line ("Nothing needs you · …") when there are none, with the main agent on a
   phone (the side panel never draws the main agent's chat, even with nothing waiting: invariant 348), and the board
   scrolling like any page. This invariant once filled the body with Needs you's rows ("N more", `fitCount`),
   never scrolling at rest, and a one-line "Nothing needs you" box; the developer's 2026-12-08 ruling recorded in 343
   (an overview that shows everything, one column on a phone and the side panel) replaced that body, and a full board
   has to scroll on a narrow surface (2026-12-17, the scene-class scan, after view-r-panel's rest checks had failed
   since 71b176da3). The view-r-panel renders check 343's rules there: one column, one Needs-you card, the empty board's
   main agent and line, the dock above the board.
   The new view costs less to open than the previous one (`tests/support/view-r-cost.ts`, as `tests/view-r.test.ts`'s
   invariant 220 check measures it, 2026-12-17: side panel 440 opens 252 texts · 329 views · 6 reads against 301 · 604 ·
   8; tab 1440 410 · 607 · 8 against 475 · 1012 · 10). 2026-12-04, the developer picked the dock on top (Q226). Guarded by
   `tests/view-r-panel.test.ts` and `tests/view-r.test.ts`.
