#!/usr/bin/env bash
# The one way a workflow installs a CLI globally (invariant 1069, global-installs-are-age-gated):
#   scripts/global-install.sh @getpaseo/cli@0.15.2 @anthropic-ai/claude-code@2.1.300 ...
#
# 2026-12-18: verify died in "Install the Paseo CLI" on #1044 and #1046. npm resolved ws@8.23.4, published 47 seconds
# earlier, and got a 404 for its tarball: the registry listed the version before it served the file. The repository's
# .npmrc sets min-release-age=7, but `npm install --global` never reads a project .npmrc (npm prints
# "(global mode enabled, ignored)" for it in `npm config ls --global`), so a global install had no age gate at all.
#
# So this script:
# - passes the age gate on the command line, the same values as .npmrc (tests/global-install.test.ts compares them):
#   every dependency at least 7 days old, Paseo's own packages exempt as they are for the project;
# - refuses an npm older than 11.10, which ignores those flags without a word;
# - retries once, after a pause, when npm fails on a registry 404 or 5xx (a file not served yet, a registry hiccup).
#   Any other failure fails at once.
set -euo pipefail

MIN_RELEASE_AGE=7
MIN_RELEASE_AGE_EXCLUDE='@getpaseo/*'
RETRY_DELAY_S="${GLOBAL_INSTALL_RETRY_DELAY_S:-60}"

if [ "$#" -eq 0 ]; then
  echo "global-install: name the packages to install, each with its version" >&2
  exit 2
fi

npm_version="$(npm --version)"
IFS=. read -r npm_major npm_minor _ <<<"$npm_version"
if [ "$npm_major" -lt 11 ] || { [ "$npm_major" -eq 11 ] && [ "$npm_minor" -lt 10 ]; }; then
  echo "::error::global-install needs npm 11.10 or later for min-release-age; this runner has npm $npm_version." >&2
  exit 1
fi

log="$(mktemp)"
trap 'rm -f "$log"' EXIT

install() {
  npm install --global "--min-release-age=$MIN_RELEASE_AGE" "--min-release-age-exclude=$MIN_RELEASE_AGE_EXCLUDE" "$@" 2>&1 | tee "$log"
}

status=0
install "$@" || status=$?
[ "$status" -eq 0 ] && exit 0

if ! grep -Eq '^npm (error|ERR!) code E(404|5[0-9][0-9])$' "$log"; then
  exit "$status"
fi
code="$(grep -Eo '^npm (error|ERR!) code E[0-9]+$' "$log" | head -n 1 | grep -Eo 'E[0-9]+$')"
echo "::warning::npm install --global failed on a registry $code; retrying once in ${RETRY_DELAY_S}s."
sleep "$RETRY_DELAY_S"
install "$@"
