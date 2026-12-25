1299. **Telegram's setup finishes in Settings** (`telegram-setup-finishes-in-settings`). Making the bot, pasting its token
   and pressing Start in its chat happen from one card: no step sends a person to the Assistant or asks for a file, and
   each address is a link. Until a bot is connected the section is one row, and nothing calls Telegram.
   A pasted token goes to the worker once, by a plain call no agent tool reaches, and its box is emptied with the answer
   (it stays only when Telegram couldn't be reached, for Try again). BotFather's whole message works as well as the token
   alone. The answer says what is wrong in plain words, never what was pasted; no status, log line or error carries it.
   It is kept (0600) only once Telegram accepted it, so a refused one leaves a working line as it was.
   Whatever a person did last decides: a token still being checked when they press Disconnect, or when a newer token is
   kept, is never saved afterwards. Remove takes the one person it stands beside, also when two share a name.
   Who is connected belongs to the bot, not to its token: a new token for the same bot (BotFather's /revoke) keeps them
   and every message still waiting, and another bot starts clean. A status read right after a new token never repeats the old one's refusal.
   The one-time code is ready as soon as the token is, and the card says when tries are left, when the code is used up and
   when it ran out.
   2026-12-22, Tom: "Why can't I just put the secrets in little boxes in the settings? Why does it take me to the
   assistant at all?" Before this Telegram had no screen at all. Guarded by `tests/telegram-setup.test.ts` and
   `tests/telegram-settings-card.test.ts`.
