1203. **A read needs no model** (`a-read-needs-no-model`). Each agent CLI makes Follow-up's reads of its own servers
   itself: no turn starts and no model runs (`server/cli-reads.ts`). Codex by `codex app-server`; Claude Code by
   `mcp_call` on its control channel; Pi 1.0.4 and later by an extension of ours whose model is a script. So a server
   connected to any one of them is listed, previewed, turned on and read on a machine without the others or mcpproxy.
   The sign-in stays inside the CLI: Follow-up never reads or copies its tokens. Only the servers being read are
   started, the developer's hooks and extensions are off for the run, and an approval or form Codex sends back is
   refused. A write-shaped name is refused before the CLI starts (sources-are-read-only), and Pi is asked again, during
   the run, whether the tool says it changes things. Because it costs no model, viewing Settings may list a new Codex or
   Pi server's tools (nothing-runs-unset). A CLI too old for it says to update it, and a signed-out server gives the
   sign-in command; only Claude Code falls back to its guarded turn, and is asked again a day later. One turn is left:
   listing a new Claude Code server's tools, whose inputs its control channel doesn't give. 2026-12-22, the developer:
   Follow-up should work "for anyone, anywhere, any provider, any source". Guarded by `tests/cli-reads.test.ts`.
