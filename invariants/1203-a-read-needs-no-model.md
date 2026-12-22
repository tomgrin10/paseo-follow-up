1203. **A read needs no model** (`a-read-needs-no-model`). An agent CLI that can make a tool call itself makes
   Follow-up's reads itself: no turn starts and no model runs. Codex does (`codex app-server`, `server/cli-reads.ts`),
   so a server connected only to Codex is listed, previewed, turned on and read on a machine without Claude Code or
   mcpproxy. The sign-in stays inside the CLI: Follow-up never reads or copies its tokens. Only the servers being read
   are started, the developer's hooks are off for the run, and an approval or form Codex sends back is refused. A
   write-shaped name is refused before the CLI starts (sources-are-read-only). Because it costs no model, viewing
   Settings may list a new server's tools (nothing-runs-unset). A CLI too old for it says to update it, and a
   signed-out server gives the sign-in command; neither falls back to a model turn. 2026-12-22, the developer:
   Follow-up should work "for anyone, anywhere, any provider, any source". Guarded by `tests/codex-reads.test.ts`.
