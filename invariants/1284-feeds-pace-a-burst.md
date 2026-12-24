1284. **A feed paces a burst** (`feeds-pace-a-burst`). The workspaces and Needs-you feeds push a change at once. Only a
   long run is spaced: after `FEED_BURST` pushes in quick succession, one per `FEED_PACE_MS` (`server/feeds.ts`) with
   everything that moved since, until it is quiet again. The last push always carries the newest state. A client that just subscribed and a read the developer asked for
   (`readsNow`) never wait. A new feed of data that a worker pass touches row by row passes `FEED_PACE_MS` too.
   2026-12-23, the developer: "make everything snappy and not laggy". On a big install the worker's pass over every
   workspace saved them one by one, each save was a push, and each push made the open page work out and draw Home
   again, hundreds of times while a workspace was opening. Guarded by `tests/feeds-pace.test.ts` (a pass over hundreds of
   workspaces is a few pushes, the last on the copy the client holds; ordinary changes are never held).
