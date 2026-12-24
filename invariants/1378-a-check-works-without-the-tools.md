1378. **A turn-end check works without the tools** (`a-check-works-without-the-tools`). The record of invariant 921 says
   what Follow-up attached, not what the agent can find. Three ways an agent asked for a `follow_*` tool ends without it:
   it looks in the wrong place (`mcp_search` is another plugin's catalog and lists none of the session's own tools); its
   tool server is still starting; or its provider left that server out of the whole session (Codex, after 30 s) and told
   nobody. So a session's tools are unproven from its open (`proven: false` in `hook-state/tools-<agent>.json`) until a
   call of one reaches the worker, and until then the Stop hook and the turn-end message, whichever checks the turn, also
   say where the tools they ask for are, by full name where the provider's naming is known, and only then how to run them
   over the bridge (`toolsMissingLine`). Only a session that was given the bridge (`FOLLOW_UP_CLI`) hears of it.
   2026-12-24: a Codex agent asked to call `follow_sync_workspace` searched `mcp_search` for it, found nothing and gave
   up, with the tool in its session. Guarded by `tests/turn-end-check-without-tools.test.ts`.
