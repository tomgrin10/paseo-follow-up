1335. **Settings sync never waits on Paseo.** (`settings-sync-never-waits-on-paseo`) Per-project settings sync by
   repository, which needs Paseo's project list. The sync uses the list as last read and re-reads it in the background;
   no reply waits for it. While the list isn't known, the per-project families (`state.projectDefaults`,
   `dispatch.rules`, `dispatch.bases`) are left out of the copy's `families`, so the app neither reads nor writes them
   there, and a write to one is refused. Unknown is never "no projects" (invariant 7). Values first read after the
   first observation are stamped as from before stamps (`at` 0), so they never beat another host's change. 2026-12-24:
   both RPCs waited for the list, and a list that couldn't be read made each project's setting look cleared just now,
   which the app then copied to the other hosts. Guarded by `tests/settings-sync-never-waits-on-paseo.test.ts`.
