1203. **A read needs no model** (`a-read-needs-no-model`). An agent CLI that can make a tool call itself makes
   Follow-up's reads itself: no turn starts and no model runs. Codex does (`codex app-server`, `server/cli-reads.ts`),
   so a server connected only to Codex is listed, previewed, turned on and read on a machine without Claude Code or
   mcpproxy. The sign-in stays inside the CLI: Follow-up never reads or copies its tokens. The other servers are
   switched off for the run, whether they come from Codex's config or a plugin; one with a dot in its name
   can't be, and a Codex that refuses starts them all, because a read is worth more. The developer's hooks are off, and an approval or form Codex sends back is
   refused. One server never costs another its read: each call has its own time, its reply is
   delivered when it is there whatever the run does later, and a tool's own error is that call's
   alone, never taken for an old Codex. A server that didn't start is not one with nothing to read: nothing is saved for
   it, and its row says why; the tools listed before still read, so the morning goes on. When the read is done Codex gets to end its servers before it is killed, so none is left. A
   write-shaped name is refused before the CLI starts (sources-are-read-only). Because it costs no model, viewing
   Settings may list a new server's tools, for `VIEW_LIST_MS` at most, the CLI's own start included, and once: one that failed waits for a check. A CLI too old for it says to update it, and a
   signed-out server gives the sign-in command; neither falls back to a model turn. 2026-12-22, the developer:
   Follow-up should work "for anyone, anywhere, any provider, any source". Guarded by `tests/codex-reads.test.ts`.
