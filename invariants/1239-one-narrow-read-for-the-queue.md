1239. **One narrow read keeps every queued PR current** (`one-narrow-read-for-the-queue`). In a queue that merges by a label, the
   queue's line changes while nothing else on the PR does, so `server/queue-reads.ts` asks for just that check, by name, with
   the labels, state, head and base, for every queued PR in one query: the tracked ones and the open page's together, at most
   every 15 s while the page is open or an agent waits, every 30 s otherwise. An empty queue or an account under its reserve
   reads nothing, a new line alone never causes a full read, and an answer asked for
   before Follow-up's own label write ended is dropped. The page's answer and the engine's pass wait on it 2.5 s at most
   (`LOOK_WAIT_MS`), so a silent GitHub holds no send. 2026-12-22, the design the developer approved. Guarded by `tests/label-queue.test.ts`.
