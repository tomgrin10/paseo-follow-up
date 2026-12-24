raw: 9_500
gzip: 2_234

Telegram's setup finishes in Settings (client/telegram-settings.tsx): the button that opens BotFather, the masked box that checks a token as it's pasted, the step that presses Start in the bot's chat with the one-time code beside it, and Details (people, two switches, another token, Disconnect). There was no Telegram screen before. The steps, links and box style are the Slack card's own, and the words for a refused token come from the worker.

Measured on 2026-12-24 against main f13878bb5: +13,433 raw / +3,364 gzip. Past the shared allowance (4,096 / 1,280) that is 9,337 / 2,084, plus about 150 bytes of room on each.
