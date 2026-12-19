1000. **Follow-up's tools are there on an agent's first turn** (`tools-are-there-on-the-first-turn`).

Every tool Follow-up's text tells an agent to call (the hook, the system prompt, tool descriptions, hints) resolves
under the name the text uses, and a first search that finds nothing gets one more try:
- Every `follow_*` and `wait_*` name in that text resolves to a tool some session role has (the union of the roles'
  tools, not each session's own set): the exact name, or the part after `mcp__<server>__`, which is how ToolSearch
  resolves a bare name.
- Wait's text (the text that names the tools to call) says to retry a search that found no Wait tool once after a few
  seconds, for a server still connecting when the first search runs.
- Follow-up sets no startup wait of its own (`CLAUDE_CODE_MCP_STARTUP_WAIT_MS`). Measured on Claude Code 2.1.337 with
  Paseo 0.21.5 (2026-12-18): Claude Code already holds the first turn for the servers Paseo passes with the session.
  With Paseo's own server delayed 3 s, a single bare `select:follow_needs_you` found the tool 10/10 times without a
  hold and 10/10 with one. This bounds the claim: a version that doesn't hold for session servers (2.1.220 with
  Paseo 0.15 missed once) relies on the retry, which covers Wait's searches only.

2026-12-17: the Wait adoption check failed once on Claude Code 2.1.220 (an intermittent race). Haiku searched for
`wait_prepare_job` while Paseo's MCP was still connecting, got "No matching deferred tools found", ran the command
with plain Bash and reported Done. The brief: "every tool name Follow-up's injected text ... tells an agent to use must
resolve when Claude Code defers MCP tools. Check ALL hints, not only Wait."

Guarded by `tests/tools-at-first-turn.test.ts` (every `follow_*`/`wait_*` name in `shared/agent-text.mjs` resolving to
a role's tool, and the retry sentence in Wait's text) and `scripts/check-wait.mjs` (the adoption case on the installed
CLI).
