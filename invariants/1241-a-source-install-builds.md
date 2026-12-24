1241. **A source install builds** (`a-source-install-builds`). Every module the client or the worker entry reaches lives in
   `client/`, `server/` or `shared/`: installed from a folder, Follow-up is compiled by Paseo, which refuses any other
   file, a type-only import and `package.json` included. What the client needs from outside is written into `shared/` by
   `scripts/build.mjs` (its version, `shared/own-version.ts`). The npm package can't show a violation, since it ships the
   client already bundled. 2026-12-23, a user reported it: `shared/own-version.ts` imported `../package.json`, so a folder
   install stayed failed with "Plugin modules belong in client/, server/, or shared/". Guarded by
   `tests/source-install-builds.test.ts`.
