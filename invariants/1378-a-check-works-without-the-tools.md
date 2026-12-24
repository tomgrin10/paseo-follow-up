1378. **A turn-end check works without the tools** (`a-check-works-without-the-tools`). The record of invariant 921 says
   what Follow-up attached, not what reached the agent: a provider that gives up on Paseo's tool server leaves every
   `follow_*` tool out for that whole session and tells nobody (Codex waits 30 s for it). So a session's tools are
   unproven from its open (`proven: false` in `hook-state/tools-<agent>.json`) until a call of one reaches the worker,
   and until then the Stop hook and the turn-end message, whichever checks the turn, also say how to run the same tool
   over the bridge (`TOOLS_MISSING_LINE`). Only a session that was given the bridge (`FOLLOW_UP_CLI`) hears of it.
   2026-12-24: a Codex agent asked to call `follow_sync_workspace` searched for it, didn't have it and gave up.
   Guarded by `tests/turn-end-check-without-tools.test.ts`.
