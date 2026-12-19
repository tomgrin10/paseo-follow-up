976. **A kept scene waits for what its fixture produces** (`scene-fixtures-match-the-app`). A screenshot scene that
   stays (one a script, a test or the README runs) waits only for what its own seed and the app draw today, and it
   renders the same in a run of its own as in a run beside other scenes. A scene whose trait empties the shared seed
   (`NARROWS_SEED` in `scripts/shots/index.mjs`) runs on its own: `scripts/screenshots.mjs` refuses to run it beside
   other names (`seedConflict`), so one scene can't drop another's workspaces. Where a scene waits for text the app
   decorates, it builds its matcher the way the app draws that text, and a test pins it to the app's function.
   A numbered line ("3. Words") is drawn as a Markdown list item, its number a node apart from its words, so a scene
   matches it with `numberedLine(3, "Words")` (`scripts/numbered-line.mjs`), never as one string.
   2026-12-16: brief-design, prs-gitlab and restart had rotted unseen. brief-design waited for its stored headline
   though the page has added "· N need you" since #884, and it clicked a chat card the Assistant's side panel
   replaced; prs-gitlab and restart failed only beside brief-design, whose trait cut the seed to three workspaces.
   2026-12-18: question-links' ql-timeline waited for "3. Should archived workspaces stay…" as one text, and
   pick-notes' pn-two for "2. Where should the export land?". Guarded by `tests/scene-fixtures.test.ts` and
   `tests/numbered-line.test.ts`.
   What a static check cannot see (a removed button a scene clicks) the beta-cut render catches: `docs/releasing.md`,
   "Cutting a release", step 3.
