1061. **A relayed request carries its id and how to answer it** (`a-relay-carries-its-id-and-how-to-answer`).

What the developer asked through the Assistant (anything relayed from a channel such as Telegram, or a question
typed to the Assistant, `send_to_agent` with `question`) is a Your-questions request (`via: "assistant"`), and the message the agent gets names the request's
id and the exact call that answers it (`context_reply {requestId, text}`), written only by `relayPrompt` in
`shared/relay.ts` and read back only by `parseRelay`. The request records where the developer asked it (`origin`:
a line and Slack's thread, or null for Paseo), read by the worker from the prompt the Assistant is answering, so its
answer (`context_reply`, `note_question`, or the turn's end) can go back there. The Assistant may name the thread only
when several are open, and only one a recent message came from. An agent that can't answer with
`context_reply` gets a plain forward, and the tool result tells the Assistant so. The Assistant's own task forwards and
the developer's answer to an agent's own ask (`reply_to_ask`) stay plain forwards: no request, no row, no unread answer
(2026-12-18, the coordinator: "drop the side effect"). 2026-12-18, the developer: "if I ask
a question on telegram I want to get the answer on telegram always"; a relayed "are we ready for the release?" reached
the agent with no id or reply instruction, and its answer stayed in its chat. Guarded by `tests/relay.test.ts` (the
contract round-trips, a relay is still a forward, the turn-end capture finds it by id) and `tests/overseer.test.ts`
(a Telegram-origin relay end to end, a chat-only answer settles it, a question typed in Paseo, `reply_to_ask` and a task
forward stay plain with no row, the untracked-agent fallback).
