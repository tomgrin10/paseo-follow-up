1298. **Setup only finds connections** (`setup-only-finds-connections`). Follow-up finds what the developer's agents
   already have (a scan lists, a test reads once) and never adds a server to an agent CLI, starts a login, or asks for a
   server address, a key or the address a sign-in ended on. The one exception is the developer's own press on Connect on
   the card's MCP Proxy side, which asks MCP Proxy to add and sign in, and the field under that row for a last page that didn't load (1306). A missing or signed-out tool is connected where their agents
   have their tools, and the next scan or test finds it. Turning a source on stays the developer's own switch or press, or
   a confirmed `set_compass`. 2026-12-23, Tom: "assistant shouldn't manage mcp servers itself, it should connect to what
   the user has"; a pasted `localhost` address can't work for someone whose Paseo runs on another machine. Replaces 340
   and 341. Guarded by `tests/source-setup.test.ts` (no code runs `mcp add` or `mcp login`, no setup tool does either).
