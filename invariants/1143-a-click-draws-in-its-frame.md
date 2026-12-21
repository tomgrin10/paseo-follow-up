1143. **A click draws in its own frame** (`a-click-draws-in-its-frame`). What a developer's click changes on screen is
   drawn in that click's frame: never after a request, a feed push, a poll or a refetch, and never behind a render
   that could come a frame later. A click whose result needs a large mount (Home's first row select, a phone row's
   tap) commits a cheap first frame (the row's highlight and the pane's bare surface, never a header of its own that could shift when the real one lands) and mounts the rest right after through
   `InItsFrame` (`client/in-its-frame.tsx`, React's deferred value, keyed by what was picked). 2026-12-21, the
   click-timing audit (task ead72c6f, `--only snappy`): the first select drew nothing for about 165 ms, a phone tap for
   190 to 250 ms; after, 27 to 61 ms. Later PRs of the same audit bring writes under it (optimistic or pending before the
   request). Guarded by `tests/a-click-draws-in-its-frame.test.ts` (the first frame commits before the whole renders;
   Home's detail pane mounts only through `InItsFrame`).
