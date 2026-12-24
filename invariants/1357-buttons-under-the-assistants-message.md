1357. **Buttons go under the Assistant's message** (`buttons-under-the-assistants-message`). The Assistant puts an agent's
   decision in its own words and names it when it sends (`slack_send` / `telegram_send`, `decisions`), and Follow-up puts
   a button per option under that message, for one decision or several, on Slack and Telegram alike. A press records the
   developer's answer as the card does and never starts an Assistant turn; the message says what was chosen, and other
   decisions in it keep their buttons. Answered or withdrawn first, it says so in one line and a press isn't recorded. A
   letter counts only when it can mean one thing: a reply that is just the letter, to a message with one decision (in a
   Slack thread also the last one sent there, with no other open). Everything else goes to the Assistant. A decision that
   isn't open sends nothing; the same key sends once, across a crash. One sent by an agent before this works as it did.
   Pictures that don't fit the message's one album are never left out silently: the cards they're on are named.
   A message that went out keeps its buttons working also when saving it failed; the next try saves it.
   2026-12-24, the developer: "think of it like this - I'm phoning my personal assistant". `ChannelDecisions.put` in
   `server/telegram-decisions.ts`. Guarded by `tests/decision-buttons.test.ts` (two threads and two agents, both with a
   Q1, a file saved by the version before) and `scripts/check-assistant-out.mjs`.
