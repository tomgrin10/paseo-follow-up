1007. **A chat search takes its tool's shape** (`a-chat-search-takes-its-tool-s-shape`). The chat recipe's message
   search matches either known schema: a `filters` input beside keywords, or Slack's own server's `query` (its modifiers
   inside) with `channel_types` and no `filters` (`propSets` in shared/brief-sources.ts). Every chat search is built by
   one function, `chatSearchArgs`, from the matched tool's input names: the ranker's DMs and mentions and Compass's
   search-path conversation read. It's handed to `SourceDirectory.call` as arguments built from the tool's schema, so no
   reader hard-codes one shape and a new shape is one branch there. A JSON reply is read by one reader,
   `chatJsonMessages`, for the ranker and Compass alike: `messages` or `results.messages`, history fields or the
   search API's. 2026-12-17, #980: with Slack's official MCP server, the search took `query`, `after` and
   `channel_types` and had no `filters`, so the chat recipe never matched and the server fell back to an Ask source.
   Guarded by `tests/chat-search-shapes.test.ts` (the official shape matches; the ranker sends no `filters` to it and
   parses its JSON reply; one reader for both parsers), with the `filters` shape's arguments unchanged
   (`tests/brief-sources.test.ts`).
