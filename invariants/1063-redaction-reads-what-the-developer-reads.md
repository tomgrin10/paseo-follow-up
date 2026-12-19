1063. **Telegram redaction matches what the developer reads** (`redaction-reads-what-the-developer-reads`).

Every text the Telegram line sends passes one filter (`TelegramChannel.outgoing`), told how Telegram reads it:
`html` (the bot's messages and agents' sends) or `plain` (pairing replies, button labels). In HTML the redaction
rules and the token cut match the shown text: entities decoded (`&lt; &gt; &amp; &quot;` and numeric ones), tags set
aside, link addresses included (`server/telegram-html.ts`). A hit is put back escaped where its match began, every tag
stays, and text no rule touched keeps its bytes; a replacement's `$` patterns mean what `String.prototype.replace`
means. The plain fallback, sent when Telegram refuses the HTML, decodes the same entities. 2026-12-18, issue #1032:
"Redaction rules run on the HTML the bot sends. They should run on the text the developer reads"; `ACME-&#52;2`,
`R&amp;D` and `<b>ACME</b>-42` got past a rule. Guarded by `tests/telegram-pairing.test.ts` (each case, both modes,
an entity-encoded token), `tests/telegram-inbound.test.ts` (end to end on the fake Bot API: an agent's HTML send, the
plain fallback, button labels as plain) and `tests/telegram-html.test.ts` (decoding, edge hits, `$` substitution).
