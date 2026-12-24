1338. **Slack's link opens the chat** (`slack-link-opens-the-chat`). The "open this DM" link names the DM itself
   (`slack://channel?team=<team>&id=<DM>`) once the line's member wrote to the app; until then it is the app's own link
   (`slack://app?...`), which on Android only opens Slack. The DM is only ever the connected app's with the current
   member, never one left from another app or member; a status read builds nothing to find it, still answers when it
   can't be read, and no log line has the DM's id. 2026-12-24, tried on the developer's Android phone. `shared/slack.ts`
   `slackDmLink`, `server/slack-inbound.ts` `dm`. Guarded by `tests/slack-channel.test.ts` and
   `tests/slack-inbound.test.ts`.
