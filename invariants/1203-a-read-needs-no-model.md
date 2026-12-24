1203. **A read needs no model** (`a-read-needs-no-model`). Each agent CLI makes Follow-up's reads of its own servers
   itself: no turn starts and no model runs (`server/cli-reads.ts`). Codex by `codex app-server`; Claude Code by
   `mcp_call` on its control channel; Pi 1.0.4 and later by an extension of ours whose model is a script. So a server
   connected to any one of them is listed, previewed, turned on and read on a machine without the others or mcpproxy.
   The sign-in stays inside the CLI: Follow-up never reads or copies its tokens. The other servers are
   switched off for the run, whether they come from the CLI's config or a Codex plugin; a Codex
   server with a dot in its name can't be, and a Codex that refuses starts them all, because a read is worth more. The developer's hooks and extensions are off, and an approval or form
   Codex sends back is refused. One server never costs another its read: each call has its own time, a reply that
   is there is kept whatever the run does later, and a tool's own
   error is that call's alone, never taken for an old CLI. A server that didn't start is not one with nothing to read:
   nothing is saved for it, and its row says why; the tools listed before still read, so the morning goes on. When the read is done the CLI gets to end its servers before it is
   killed, and what is left in its process group is ended after it, so none is left. The reply is the server's own and
   whole, never what a CLI cut for its model, and no copy of it stays on the disk. A tool whose name the CLI shortened is
   judged by its own name, and left out when that isn't known. A write-shaped name is refused before the CLI starts (sources-are-read-only), and Pi is asked again, during
   the run, whether the tool says it changes things. Because it costs no model, viewing Settings may list a new Codex or
   Pi server's tools, for `VIEW_LIST_MS` at most, the CLI's own start included, and once: one that failed waits for a check (nothing-runs-unset). A CLI too old for it says to update it, and a signed-out server gives the
   sign-in command; only Claude Code falls back to its guarded turn, and is asked again a day later. One turn is left:
   listing a new Claude Code server's tools, whose inputs its control channel doesn't give. 2026-12-22, the developer:
   Follow-up should work "for anyone, anywhere, any provider, any source". Guarded by `tests/cli-reads.test.ts`.
