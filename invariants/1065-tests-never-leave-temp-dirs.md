1065. **Tests never leave temp dirs behind** (`tests-never-leave-temp-dirs`). Only `tests/support/store-temp-dir.ts`
   makes a temp directory or reads the temp root. Tests use `tempDir(t, prefix)` (removed after the test),
   `fileTempDir(prefix)` (removed when the test or file that made it ends; `base` for a short /tmp socket path or one
   under the home dir) or `tempPath(...)` for a path nothing creates. No `mkdtemp`/`mkdtempSync` or `tmpdir()` call
   anywhere else under `tests/`, imported, dynamically imported or as `os.tmpdir()`. 2026-12-18: `tests/updater.test.ts`
   made a temp dir per rig with a bare `mkdtemp(join(tmpdir(), ...))` and never removed it; a dev VM's /tmp reached 19k
   entries, 10,349 of them `updater-*`. esbuild rereads every ancestor directory on each resolve, so Paseo 0.15.4's
   plugin compile (~2,000 resolves in a row) took 62 s under /tmp instead of 6.6 s, and every local `test:scale` died at
   its second `plugin enable` on the CLI's 60 s request timeout. Guarded by `tests/store-temp-dir.test.ts` (a
   syntax-tree scan of every file under `tests/`, with fixtures for each call shape).
