1056. **A forced click is confirmed** (`a-forced-click-is-confirmed`). A screenshot scene's `click({ force: true })`
   skips Playwright's own checks (visible, stable, takes the click), so it is followed by a wait on what it should
   change (a `waitFor`, `until`, or a click on what it opened), never only a sleep: a click that lands on nothing fails
   where it happened, not a minute later on something else. A Paseo tab is clicked as its own button
   (`[data-testid^="workspace-tab-"]` with its `aria-label`), never by its title's text, and only when it isn't
   selected. 2026-12-18: agent-card's crew-panel shots clicked the contributor's tab by text with force; while the tab
   strip laid out, the text matched an inert copy of the title (`pointer-events: none`), the click switched nothing,
   and the shot timed out on a Chat fold that only shows beside the contributor (flaky alone, failing every run after
   the other crew shots). Guarded by `tests/screenshot-forced-clicks.test.ts`.
