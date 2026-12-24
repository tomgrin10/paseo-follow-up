1360. **Still out after ten minutes, it goes straight** (`still-out-after-ten-minutes-it-goes-straight`). When the
   Assistant has been out for ten minutes, an agent's answer or open decision that waits for it goes to the line
   itself, on Slack and Telegram alike, in its thread, marked "Straight from <workspace>, because the Assistant can't
   answer now", a decision with its buttons. Never twice: it is taken out of the queue first, what the Assistant
   already told or put doesn't go, and the notice the Assistant gets once it's back says what already went out instead
   of asking it to say it. One still open under the bot the line had before isn't on this line, so the Assistant still
   says it. `owed.json` holds the step before it is taken, so a restart sends it once. Busy isn't out.
   The developer's own messages always wait for the Assistant. No model run but the Assistant's one turn. 2026-12-24,
   the developer wants everything to go through the Assistant; an outage of hours must not hold an answer or a
   decision that long. `LineOwed` in `server/line-owed.ts`, `shared/straight.ts`, `ChannelDecisions.straight`. Guarded
   by `tests/line-owed.test.ts`, `tests/straight.test.ts` (two threads, two agents, a file saved by the version
   before) and `scripts/check-assistant-out.mjs`.
