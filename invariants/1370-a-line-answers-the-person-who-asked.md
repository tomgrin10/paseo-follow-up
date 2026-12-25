1370. **A line answers the person who asked** (`a-line-answers-the-person-who-asked`). With several people paired on
   Telegram, an answer, a decision, news of handed-over work and what goes straight belong to whoever asked for it, never
   to whoever wrote last. The chat is read from the message the Assistant is answering when it asks an agent or hands
   work over (`LineOwed.askedBy`), kept with the request (`relays.json`) or the handoff (`handoffs.json`), and goes along
   to the notice and to what Follow-up sends itself. Not known, with several people: the Assistant hears of it and
   Follow-up sends nothing there. The chat is kept as recorded and looked up once, when something goes out: an asker
   unpaired since never turns into "not known", so never into the one person left. Asked while the line wasn't connected, it is still theirs, and the bot follows. The
   notice names them by a `to` that means only them (`personFor`), else by their id. `telegram_send` without `to` is refused then. And nothing on that way is lost or said
   twice: a notice counts as withdrawn only when it never left the queue, a decision whose send failed waits and is tried
   again, and a straight send isn't tried again while a turn runs or once the Assistant wrote about it. 2026-12-24, found
   in review: the answer and the buttons went to the person who had written last. `server/telegram-people.ts`,
   `RelayReturn.bind`, `MessageQueue.withdraw`. Guarded by `tests/two-people-on-telegram.test.ts`,
   `tests/line-owed.test.ts`, `tests/message-queue.test.ts`, `tests/decision-buttons.test.ts` and
   `scripts/check-assistant-out.mjs`.
