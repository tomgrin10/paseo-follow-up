468. **A plugin-list copy stays on reviewed versions** (`a-catalog-copy-stays-reviewed`). A copy installed from Paseo's
   plugin list is offered, by hand or by Install automatically, only the version that list has reviewed
   (`RegistryChecker`'s `source`, `server/update-registry.ts`; `offer`, `server/updater.ts`), and Paseo itself installs
   it (`route: "catalog"`, `server/update-watchdog.mjs`). npm's newer versions are never offered, a list that can't be
   read means nothing is known, and a Beta choice, synced from another host too, doesn't move it. It leaves the list
   only through Move to npm (`moveToNpm`; `install_update` with `npm: true`), which says what changes first. A bad
   version goes back through npm, because the list no longer has the old one: only when npm serves the very file that
   ran before (its hash is read from Paseo's lockfile before the update and compared before anything is removed), else
   the new version stays, and Home and Settings say so. When neither the
   old nor the list's version installs, or the installer is killed between remove and install, Follow-up is missing until
   someone installs it again; its data stays. That copy is marked "on npm for now"
   (`catalog-home.json`): the version that failed is never offered or installed again (one whose install itself failed never ran, so it stays
   on offer, and automatic waits an hour before another try), the next reviewed one brings it
   back to the list under the person's own update setting, and the mark goes when they install something else.
   "Reviewed versions only" (`reviewedOnly`) puts an npm copy back on the list the same way, never with a downgrade.
   Settings and the mark are on disk before every remove. 2026-12-24, the developer, on the review note our listing
   got for switching copies to npm on their first update: change the behaviour, not the wording. Replaces "a registry
   install updates from npm" (2026-12-14). Guarded by `tests/registry-updates.test.ts`,
   `tests/catalog-copies-stay-reviewed.test.ts` and `npm run test:registry-updates` (the real installer in an isolated
   daemon).
