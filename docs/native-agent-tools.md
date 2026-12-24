# Serving a plugin's agent tools without a process per agent

Follow-up 1.4.0-beta.2 stopped running a `node mcp.mjs` stdio server inside every Claude and Codex session. On the
VM that was 34 processes and about 1.9 GB of private memory, plus one process in every non-Paseo Claude session
because of a user-scope registration. This note is the pattern, written so another plugin (Smart Session next) can
copy it.

## The mechanism (Paseo 0.15+)

`agent.session_open` hands a plugin `request.tools`. Push `AgentToolDefinition`s onto it:

```ts
server.before("agent.session_open", async ({ request }) => {
  if (!Array.isArray(request.tools)) return request; // Paseo 0.14: fall back (below)
  return { ...request, tools: [...request.tools, {
    name: "smart_status",               // [a-z][a-z0-9_]*, ≤64; prefix it (see below)
    description: "One short sentence.",
    input: z.object({ … }),            // zod; the host turns it into JSON Schema and parses input with it
    async execute(input, { agent, paseo, signal }) {
      // runs in your plugin process; agent.id comes from the daemon
      return { text: JSON.stringify(result) };   // or { isError: true, text }
    },
  }] };
});
```

The daemon then lists these tools on the agent's existing Paseo MCP server (`mcp__paseo__<name>` in Claude,
`paseo.<name>` in Codex) and routes calls to `execute` in your plugin process over IPC. No new process, no port, no
token code of your own.

## Why it's better than a per-agent stdio server

- **Memory.** Zero per agent; the calls run in the plugin process you already have.
- **Identity.** `context.agent.id` comes from the daemon's per-agent MCP endpoint and token. A stdio bridge only knows
  `PASEO_AGENT_ID` from its environment, and any local process holding the daemon password could claim any id.
- **Lifecycle.** Tools are detached when the agent closes or the plugin reloads, so nothing outlives your worker. Paseo
  0.17.5+ gives an open session the reloaded plugin's tools at its next MCP request.

## Things to get right

1. **Prefix every name** (`follow_`, `smart_`). Plugin tools share one namespace with Paseo's own tools; a collision
   throws and takes down the agent's whole Paseo tool list.
2. **The list is fixed per session open.** There's no `notifications/tools/list_changed`. Attach everything the
   session could need for its lifetime and re-check permissions inside `execute` on every call
   (`server/native-tools.ts`: `attachableTools` vs `availableTools`). Keep that list small: a long tail of rarely used
   tools goes behind a lookup pair (Follow-up's `find_action`/`run_action`), so ~100 schemas don't ride every turn.
3. **No MCP `instructions`.** Put role text in your agent hooks (`SessionStart`, which Claude also fires after
   compaction) and keep tool descriptions short: the Paseo tool list is shared by every plugin. Claude keeps hook
   context for the session, so send it once per session instead of on every prompt (`agent-hook.mjs`:
   `shouldRepeat`). Follow-up's main-agent text was ~1.3k tokens per turn before that change.
4. **Know when the host won't serve them** and fall back to a stdio server for that launch only:
   no `request.tools` (Paseo 0.14), `daemon.mcp.enabled === false` or `injectIntoAgents === false` in
   `config.json`, or a `disabledTools` entry that names one of yours (`nativeToolsAvailable`). **Respect an explicit
   off**: when the developer set the host's Enable tools off (`daemon.tools.enabled === false`) or this provider's Paseo
   tools off (`agents.providers.<id>.paseoTools.enabled === false`), offer nothing at all, no native tools and no stdio
   bridge, and tell the agent and the developer why (`toolDelivery` returns `"off"`, `FOLLOW_UP_TOOLS=off`; Follow-up
   invariant `an-explicit-off-is-respected`). Unset or default settings keep the fallback.
5. **Never register globally.** A user-scope MCP entry (`~/.claude.json`, `~/.codex/config.toml`) starts the
   process in every session on the machine. Check every home Paseo launches with: the defaults,
   `CLAUDE_CONFIG_DIR`/`CODEX_HOME` in `agents.providers.<id>.env`, and zerosub's
   `~/.paseo/zerosub/homes/<id>/`. Zerosub copies the main `.claude.json`'s servers into its homes, so remove the
   entry from the main file too (`server/mcp-registrations.ts`).
6. **Tell the hooks and UI which names the agent has.** Sessions opened before the upgrade keep the old names
   until they reopen. Follow-up sets `FOLLOW_UP_TOOLS=native|stdio` in the agent env and matches both
   name forms wherever it reads tool calls.
7. **Survive your own updates.** A plugin reload (every `paseo plugin update`) drops the tools of every open session.
   Paseo 0.17.5+ (getpaseo/paseo#10106) runs `agent.open.before` again at the agent's next MCP request and serves the
   new tools, mid-turn too; everything else that open returns waits for a reopen. An older Paseo can't re-attach them:
   it reopens a stale session only before that agent's next prompt (`reloadStalePluginSession`). An agent mid-turn
   keeps listing the tools and every call fails with `-32602 Tool <name> not found` until the turn ends. Follow-up
   writes a per-worker instance id (`tools-instance.json`, only while it holds the worker lock) and, at each native attach, the instance that attached that
   session (`hook-state/native-<agentId>.json`); when they differ, the agent hook tells the agent once to use the
   stdio bridge until the session reopens, and names the bridge's tools in its Stop text. On a Paseo that re-attaches
   (`TOOLS_REATTACH_SINCE`) the file says so (`reattaches`), and the hook does neither.
   `scripts/check-native-tools.mjs` reloads the plugin under an open session and checks all three: the native call (it
   works from 0.17.5, fails before), the bridge, and the native call after the next prompt. It also checks that
   changed instructions lead a tool result only where they changed.
8. **Gate on records, not tool names.** Anything that must know whether the agent did something (Follow-up's Stop hook:
   did it sync?) should read a record the RPC handler wrote, because the same call can arrive natively, through the
   stdio server, or through a shell bridge spelled however the agent likes (`node "$FOLLOW_UP_CLI" call …`).
   Follow-up dates a shell call from the end of the previous tool call, so a call that confirmed sync while it ran
   satisfies the check.
9. **Reuse your handlers.** Follow-up records every `server.handle` handler in a map and calls it in-process from
   `execute` with `{ paseo: context.paseo }`, so the stdio bridge and the native tools run the same code.

10. **Be there on the first turn** (invariant `tools-are-there-on-the-first-turn`). Claude Code serves plugin tools as
   deferred MCP tools behind ToolSearch. Names are not the problem: a bare `select:wait_prepare_job` resolves to
   `mcp__paseo__wait_prepare_job` once the server is up, and `tests/tools-at-first-turn.test.ts` checks that every tool
   name in Follow-up's agent text resolves to a tool a session has. Timing can be: on 2.1.220 with Paseo 0.15, a search
   ran while Paseo's MCP was still connecting and found nothing, so Wait's text says to retry a search that found no
   Wait tool once after a few seconds. Follow-up sets no startup wait of its own (`CLAUDE_CODE_MCP_STARTUP_WAIT_MS`):
   measured on 2.1.337 with Paseo 0.21.5 (2026-12-18, 5 runs each), Claude Code already holds the first turn for the
   servers passed with the session. With Paseo's own server delayed 3 s, the first bare search found the tool every
   time with and without a hold. A slow 6 s server passed with the session delayed the first output in both arms
   alike (median 7.7 s vs 7.5 s).

## Testing it

`scripts/check-native-tools.mjs` starts an isolated daemon with its agent MCP on, attaches tools to fixture
agents, reads each agent's launch config (no per-agent stdio server), then calls a tool over the daemon's MCP
endpoint the way Claude would and checks the caller's identity resolved. `--stdio` runs the old path for comparison.
