1060. **A request that starts on Telegram ends on Telegram** (`a-request-ends-where-it-started`).

A Your-questions request whose `origin` is Telegram (invariant 1061) is bound, the first time it is seen asking, to
the chat that wrote last, the developer's newest message there (every message about the request quotes it), and the
bot connected then (`telegram/relays.json`, never in the request itself; a request
first seen already settled is never guessed a chat). When it settles, whichever way the agent answered
(`context_reply`, `note_question`, or the turn's end), exactly one message goes to that chat through
`TelegramInbound.reply` (the one outgoing path: redaction, once per key `relay:<id>`): the answer, that it was
answered in a chat that couldn't be read, or why the ask failed; a withdrawn one sends nothing. A reply to that
message goes to the Assistant (invariant 1342). No answer 10 minutes after delivery means one short status
(`relay-status:<id>`), never silence. A different bot connected since means the answer stays in Paseo. A question an
agent opens (`ask_question`, `follow_needs_you`) while handling such a request goes to the same chat too. Without a
Telegram-origin request nothing loads, reads or runs. 2026-12-18, the developer: "if I ask a question on telegram I
want to get the answer on telegram always". Guarded by `tests/relay-return.test.ts` (once, every settle kind, the
status, Paseo origin costs nothing, another bot, a refused send retried, a restart keeps the binding, a decision
forward) and `tests/telegram-inbound.test.ts` (a Telegram message relayed to an agent gets its `context_reply` back
in the same chat, end to end on the fake Bot API).
