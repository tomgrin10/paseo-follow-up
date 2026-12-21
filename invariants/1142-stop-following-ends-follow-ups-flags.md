1142. **Stop following ends Follow-up's flags** (`stop-following-ends-follow-ups-flags`). The PR flags Follow-up
   raises itself on an agent (a merge conflict, red checks, threads to fix) live only while that agent's workspace is
   followed. Once the developer stops following it, every such flag on its main agent and its PRs' registered agents
   is withdrawn on the next pass, so the workspace leaves Needs you; an agent still on a followed workspace keeps its
   facts, and the agent's own asks (a permission, a question) stay. `liveFacts` (`server/inbox.ts`) is the one place
   that decides which facts still hold, and it covers unfollowed workspaces too. 2026-12-21, the click-timing audit
   (task ead72c6f): after Stop following and its confirm, the row stayed on Home as "Review · Merge conflict to fix on
   #160" indefinitely. Guarded by `tests/stop-following-clears-flags.test.ts`.
