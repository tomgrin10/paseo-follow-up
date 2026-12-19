1011. **One set of CLI pins, and a real agent on it sees the tools** (`agent-pins-one-source`, `a-real-agent-sees-the-tools`).
   `scripts/agent-pins.json` is the only place Paseo's CLI and the agent CLIs (claude, codex) are pinned. Every
   workflow installs them through `node scripts/pins.mjs --npm`, and harness-slot runs only what
   `install-agent-clis.mjs scripts/agent-pins.json` installed: it refuses to run (exit 97) when that differs from the
   checkout's pins. Each install step runs `set -euo pipefail`, resolves `specs=$(node …pins.mjs --npm …)` in its own
   assignment and then runs `npm install --global $specs`, so a refused pin fails the step instead of a bare npm
   install. A workflow that checks out another revision (a probe's or a planted run's sha) reads the pins from the
   workflow's own revision, since that tree can predate them; a publish retry installs the tag's own pins, which its
   `test:install` compares with PATH, and says when an older tag without them falls back to the workflow's (CodeRabbit
   on #1011, 2026-12-18). The pins are a server fingerprint input (with the scale jobs), so a pin-only bump is judged by
   the memory gates; the CI/publish CLI parity test resolves both workflows' pins calls. The pinned claude must ask for
   an MCP protocol the pinned Paseo serves (the file's `mcp` table).
   `test:install` proves it on every non-draft PR: `scripts/check-agent-tools.mjs` starts a real claude agent on the
   pinned CLIs, answers its model calls from a local fake Anthropic API (no credentials), and fails unless the CLI
   lists every tool the daemon attached for Follow-up as `mcp__paseo__<name>`, or when the CLIs on PATH aren't the pins.
   The newest Paseo the harness runs for 0.16+ checks is pinned there too (`newestPaseo`, `HARNESS_PASEO=newest`;
   `0.16` is its old name): until 2026-12-18 that label ran whatever ~/.local held (0.21.5), so a live Paseo update
   moved every 0.16+ render with no diff.
   2026-12-17: CI ran Paseo 0.15.2 with claude 2.1.300 (asks for MCP 2026-07-28, while 0.15.x serves through 2025-11-25),
   while the harness ran 0.15.4 with claude 2.1.220. A real agent on CI's pins would get no Paseo tools, and no CI
   check noticed: check-install uses a fixture provider, check-native-tools speaks MCP itself, and check-wait skips.
   Brief: "one consistent set of pins … used by CI and by harness-slot alike, from one source of truth, with a test
   that fails when they drift apart". Guarded by `tests/agent-pins.test.ts`, `tests/server-fingerprint.test.ts`, `tests/publish-gate.test.ts`,
   `scripts/check-agent-tools.mjs` and
   the harness tools' own pin-drift test (outside this repo).
