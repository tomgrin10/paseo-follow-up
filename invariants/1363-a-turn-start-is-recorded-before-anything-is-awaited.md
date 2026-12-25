1363. **A turn's start is recorded before anything is awaited** (`a-turn-start-is-recorded-before-anything-is-awaited`).
   Paseo runs one event's handlers one after another, each awaited, but a turn's start and its end apart, so the end of a
   short turn overtakes a start handler that waits behind a slow one. What a turn's end reads is set in the first
   `agent.turn_started` handler, before its first await; a new start handler that only does slow work goes after it.
   Guarded by `tests/turn-start-recorded-first.test.ts`.
