1306. **Connecting through MCP Proxy** (`connect-through-mcp-proxy`). Beside the line that says a claude.ai connection works
   only for their Claude agents, the connect card offers MCP Proxy, for every agent, and a way back; with no claude.ai
   account the card opens on it. It is offered only where it works: MCP Proxy is there and answers `mcp-proxy.endpoint`, or
   the version in Paseo's list installs and has that RPC. It connects only a service whose server registers its own
   client (Linear), and says which rows work for whom. The press adds that server once: one the developer limited to a
   group, or turned off, is never doubled for everyone. The sign-in opens in a Paseo browser tab where there is one,
   always with the usual browser beside it, and whichever finishes turns the row green. On a phone or
   another computer than Paseo's the last page can't load, so the row finishes that sign-in too: "The last page didn't
   load?" opens one field for its address. Only an address of the sign-in that is open is taken; it carries a one-time
   code, so it goes to MCP Proxy and is never logged, kept, repeated in an error or given to the Assistant, which still
   never asks for one. Reading Paseo's list never holds the card. MCP Proxy keeps the tokens;
   Follow-up stores its endpoint and the key file's path, never a key, and reads it beside the usual host. 2026-12-23,
   Tom, after picking claude.ai first: "Maybe still give an option to do it through mcp proxy, and let the user know it
   works only for his claude if he won't". Guarded by
   `tests/connect-through-mcp-proxy.test.ts`; both sign-ins run in the `connect-mcp-proxy` scene.
