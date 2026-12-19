997. **User-scoped servers load from the first turn** (`user-scoped-servers-load-from-the-first-turn`). The agent
   reader (server/source-hosts.ts) resolves where Claude Code keeps user-scoped MCP servers in one place,
   `claudeJsonPath()`: `$CLAUDE_CONFIG_DIR/.claude.json` when set, else `~/.claude.json`, never a file inside the
   config folder. Every turn, the first included, passes the servers it names from that file with `--mcp-config`, and
   nothing sets that path lazily after a turn has run. A server kept in `source-tools.json` with no tools isn't a final
   answer. The developer's explicit actions (setup's Test, Check sources again) list it again, and background checks
   never spend on it (nothing-runs-unset). 2026-12-17, #980: a user-scoped chat server failed setup's Test with "It
   has no tools Follow-up can read". The first turn had read `~/.claude/.claude.json`, run without the server, and
   kept it with `tools: []`, and nothing ever listed it again. Every test had passed `claudeJson` explicitly. Guarded by
   `tests/source-hosts-user-scope.test.ts` (no `claudeJson` given: the first turn passes the server from `HOME` or
   `CLAUDE_CONFIG_DIR`; a decoy inside `~/.claude` is never read; an empty entry is listed again only on an explicit
   action).
