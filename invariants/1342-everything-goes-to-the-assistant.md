1342. **Everything written on a line goes to the Assistant** (`everything-goes-to-the-assistant`). On Slack and Telegram
   alike, whatever the developer writes goes to the Assistant, whoever posted in that thread or sent the message they
   reply to. What agents sent there is kept and comes with the reply, with each agent's id and workspace, whole once and
   then its start, and Slack's thread is named by its id. Every one of those lines is marked `[thread]`: never the
   developer's words, approval or answer (invariant 1282). The only other way in is the developer's own pick, Telegram's
   `/to`. A press or a letter that answers a decision still answers it. A file saved when threads pointed at agents
   heals as it's read, a reply waiting in it included, under its old key. Slack's waiting messages are still saved with
   `target: assistant`: an older version reads it after a rollback. 2026-12-24, the developer: "I want everything
   to go through the assistant". `shared/channel.ts` `threadInput`, `server/slack-inbound.ts`,
   `server/telegram-inbound.ts`. Guarded by `tests/slack-inbound.test.ts` and `tests/telegram-inbound.test.ts` (two
   threads with two agents, a file from 2.11.0-beta.4, `/to`).
