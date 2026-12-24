1062. **A decision asked while the developer is on Telegram is answered there** (`a-decision-asked-on-telegram-is-answered-there`).

A question an agent opens (`ask_question`, a `needs_you` decision) while it handles a request asked on Telegram
(invariant 1060), or any open question while the developer wrote on Telegram in the last 30 minutes with the
`questions` setting on (off by default, `telegram_act questions`), goes to that chat as one message with one button
per option (the agent's pick marked Recommended, as on the card), through `TelegramInbound.reply` (the filter, once
per question; button labels filtered too). A paired person's press, a reply with an option's letter, or a reply in
their own words (Something else) records the answer through `Engine.answer` as the developer, exactly as Paseo's card
does. A bare letter answers only the chat's single open decision; with more open, none, and the bot asks which; the message then says what was chosen and loses its buttons, and a second press records
nothing. Answered or closed in Paseo, the message says so once. Nothing loads before the first decision is sent.
2026-12-18, the developer: "if I ask a question on telegram I want to get the answer on telegram always"; a decision
opened while answering one could only be answered in Paseo. Guarded by `tests/telegram-decisions.test.ts` (buttons,
Recommended, press once, typed letter, own words, two open, answered or closed elsewhere, a refused answer, another bot, a restart) and
`tests/telegram-inbound.test.ts` (end to end on the fake Bot API: an unpaired press does nothing, the developer's
press answers and edits, a typed letter answers and is never delivered, a Paseo answer updates the message).
Since 2026-12-24 an agent's decision goes through the Assistant first (`decisions-go-through-the-assistant`); this is
how one goes when there is no Assistant, or when it is the Assistant's own.
