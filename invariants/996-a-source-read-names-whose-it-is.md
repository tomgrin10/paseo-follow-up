996. **A source read names whose it is** (`a-source-read-names-whose-it-is`). Every outside read
   (`SourceDirectory.call`, `SourceDirectory.callTool`, `AgentReader.read`, `askSource`) takes a required `trigger`,
   the usage record's word for the action it serves. There's no default, so no caller can fall back to `background`
   by leaving it out. A developer's click (an Ask preview or Retry, Compass's picker search, a manual Compass read) reads
   as `developer`, an agent's as `agent`, and the morning round, the ranker and the Summary as `background`. The
   agent reader's turn takes that trigger, so the background hourly ceiling holds only background reads. A round
   that gathers a developer's read with background reads is the developer's (a-morning-is-one-read). 2026-12-17, #979:
   a developer-clicked Ask preview failed with "Follow-up's hourly budget for background AI work is used". Ask passed its
   trigger to its model calls but not to its reads, and the reader defaulted the missing trigger to `background`.
   Guarded by the type (tsc) and `tests/source-hosts.test.ts` ("a source read says whose it is": a developer's Ask
   reads past the ceiling, a background one is held). `tests/one-source-host-chain.test.ts` also drives the ranker on
   the agent-reader host (#979's first report, `spawn mcpproxy ENOENT` on 2.8.1, fixed by #944). Invariant 944's
   guard had only driven it through the endpoint.
