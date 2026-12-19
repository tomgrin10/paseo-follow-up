1069. **A workflow's global CLI installs take the same age gate as the project's, and survive a file the registry hasn't served yet** (`global-installs-are-age-gated`).

`npm install --global` never reads the project `.npmrc` (npm marks it "(global mode enabled, ignored)"), so the
repository's `min-release-age` and its exclude never reach a global install. Every global install in
`.github/workflows/` goes through `scripts/global-install.sh`:
- it passes `.npmrc`'s gate on the command line (`--min-release-age=7`, `--min-release-age-exclude=@getpaseo/*`): every
  dependency at least 7 days old, Paseo's own packages exempt as they are for the project;
- it refuses an npm older than 11.10, which ignores those flags without a word;
- it retries once, after a pause, when npm fails on a registry 404 or 5xx; any other failure fails at once.

A job that checks out another revision (publish, scale-probe, scale-planted) takes the script from the workflow's own
sha into `.ci-tools`, since that tree can predate it. The publish job's `npm install --global npm@<version>` is the one
raw install left: npm bundles every dependency, so it resolves nothing from the registry.

2026-12-18: verify died in "Install the Paseo CLI" on #1044 and #1046. npm resolved `ws@8.23.4` 47 seconds after it was
published and got a 404 for its tarball, because the registry listed the version before it served the file.

Guarded by `tests/global-install.test.ts`: no workflow line runs a raw global install, `.ci-tools` jobs check the helper
out at the workflow's sha, the helper's gate equals `.npmrc`'s, and against a fake npm the gate is passed, a 404 or 5xx is
retried exactly once, other failures aren't, and an old npm installs nothing.
