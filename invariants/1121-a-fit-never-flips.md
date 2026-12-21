1121. **A fit never flips** (`a-fit-never-flips`). A measured fit whose result changes the room it measured settles:
   after at most one change it holds. A desktop Home row's chip rail (`ChipRail`, `client/home-list.tsx`) folds chips
   into "+N" by their boxes in its wrap, and folding widens the rail by the count's room (`least`: `morePx` beside a red
   chip's hold), so the next measure could fit the chip again, drop "+N" and narrow the rail. The rail decides through
   `settleFit` (`shared/steady-fit.ts`), latched on everything the fit does not drive: the row's width (the rail's
   parent), the row's sig, what the row draws beside the rail (`words`: the shown title, the line with a search hit,
   the word and the mark) and the chips' own widths (a folded chip keeps its layout, so only the Interface size or the
   font moves them; CodeRabbit on #1121): when the decision just asked for leads straight back to the one drawn, it keeps the folded side
   (`foldsMore`, its chips whole) until one of those changes; any other change goes through at once, so a
   wider row still brings the chip back. Any other fit that measures room its own result changes goes through the same
   latch or measures a slot that keeps its width whatever it draws (kit's `Button` and `WholeOrNone`, `ChipLine`, the
   view's dock). 2026-12-20, the developer's screen recording: one pinned row flipped several times a second between
   its red PR chip with a longer status line ("… · sen…") and "+1" with a shorter one, and never settled. Guarded by
   `tests/steady-fit.test.ts`, the `a-fit-never-flips` status invariant (`tests/status-invariants.test.ts`) and
   `scripts/screenshots.mjs --only rowchips` (every list width from 460 to 300 px, a pixel at a time: each rail changes
   at most once in 24 frames).
