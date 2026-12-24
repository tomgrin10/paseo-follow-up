1335. **Settings sync never waits on Paseo, and a setting is cleared only when its entry is gone.**
   (`settings-sync-never-waits-on-paseo`, `a-setting-is-cleared-only-when-its-entry-is-gone`) Per-project settings
   (tracking, base branches, team rules) sync by repository, which needs Paseo's project list and each project's
   repository. The sync uses the list as last read and re-reads it in the background (`KnownProjects`); no reply waits
   for it, and a reading that never ends doesn't stop the next. A list that isn't known, a project that left it and a
   repository git can't read are all unknown, never "cleared" (invariant 7). With no list, the per-project families are
   left out of the copy's `families`, so the app neither reads nor writes them there. For one project,
   `settings-sync.json` keeps its repository as last known, for reads only; a stored entry that never had one leaves the
   keys that vanished alone. A real clear still reaches every host, also while another stored project is unknown. A
   value that only became readable is stamped as from before stamps (`at` 0), or just after the clear an older version
   took it for, so it never beats what another host set since. 2026-12-24: both RPCs waited for the list, and a list
   that couldn't be read made each project's settings look cleared just now, which the app copied to the other hosts.
   Guarded by `tests/settings-sync-never-waits-on-paseo.test.ts` (two hosts through the app's plan and writes) and
   `tests/settings-sync-clear-reaches.test.ts` (the real worker and the screen's RPC).
