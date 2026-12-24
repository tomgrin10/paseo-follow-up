1060. **A request that starts on a line ends there** (`a-request-ends-where-it-started`).

A question the developer asked on Slack or Telegram is answered there, by the Assistant (invariant 1350), in the thread
it was asked in. For a decision an agent opens (`ask_question`, `follow_needs_you`) while it handles such a question,
the place is kept on the line's side: a request whose `origin` is that line (invariant 1061) is bound, the first time
it is seen asking, to the person who asked (invariant 1370), their newest message there (the decision quotes it) and the
bot connected then (`relays.json`, never in the request itself; one first seen already settled is never guessed a
chat). A different bot connected since means the decision stays in Paseo. A settled one is marked answered there and
nothing is sent, so an older version after a rollback doesn't answer it again. Without a request from the line nothing
loads, reads or runs. 2026-12-18, the developer: "if I ask a question on telegram I want to get the answer on telegram
always". Guarded by `tests/relay-return.test.ts`.
