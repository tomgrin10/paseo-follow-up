1356. **An agent's decision goes through the Assistant** (`decisions-go-through-the-assistant`). A decision an agent opens
   about something the developer asked for on Slack or Telegram (a relayed request, or work the Assistant handed over
   from there), or any open one with Telegram's `questions` setting on, is never posted on the line by itself. It waits
   two minutes from the line's first with the others there (`decision-bundle.json`); what was answered, withdrawn or put
   off meanwhile drops out, and the Assistant gets the rest in one notice, once, across restarts: one turn a bundle. The
   notice names each question, its workspace, agent and Slack thread; the agent's words are on `[thread] ` lines
   (invariant 1282). Nobody tells the same decision twice: one taken here gets no handed-over-work notice. With no
   Assistant here, or for the Assistant's own question, it goes to the line itself (invariant 1062). Without a decision
   for a line nothing loads. 2026-12-24, the developer: "I want everything to go through the assistant".
   `server/decision-bundle.ts`, `shared/decision-report.ts`. Guarded by `tests/decision-bundle.test.ts` (two threads and
   two agents, settled meanwhile, two lines, restarts, an Assistant that can't be told, none at all, an agent's words
   never the developer's), `tests/overseer.test.ts`, `tests/line-owed.test.ts` and `scripts/check-assistant-out.mjs`.
