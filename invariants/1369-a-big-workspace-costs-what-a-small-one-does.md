1369. **A big workspace costs what a small one does** (`a-big-workspace-costs-what-a-small-one-does`). Opening, scrolling and
   leaving open a workspace of 1,300 PRs and 700 tasks takes the renders, restyled elements, reads, bytes and calls a
   small one takes, but for a stated margin; a burst over every workspace builds Home's model less often than the
   worker pushes; a reload resumes the big list from its kept copy (invariant 1292), also when the start freezes, and
   reads only what a start shows (invariant 142). It is judged in counts against the same run, never in milliseconds,
   so a busy machine can't fail it; the limits are in `scripts/big-workspace-rules.mjs`. 2026-12-23, the developer:
   "Scrolling and using workspaces gets slow and laggy when tons of follow-up stuff exists". Guarded by
   `scripts/check-big-workspace.mjs`, run by hand (CI has no browser) before each rc and before a beta that changes
   `client/` or what the worker sends to the app, and its rules by `tests/big-workspace-rules.test.ts`.
