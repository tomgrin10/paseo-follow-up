1059. **A PR is checked with its host before it is registered** (`register-checks-the-pr-exists`).
   register_pr asks the PR's host once, with one read of cost 1 (`Github.prExists`), whether a PR it doesn't track yet
   exists. It goes through the owner's account chain like every read; for GitLab, glab reads the merge request. It
   refuses only on the host's own not-found answer: no signed-in account sees the repository, or the repository has no
   such number. The refusal (`missingPrError`) names the slug and where to check it. Anything uncertain (GitHub off, a
   critical budget, a rate limit, a failed read, glab missing) stores the PR as before, and a PR already tracked is never
   read again here. 2026-12-18, issue #1026: an agent registered a PR under a mistyped org. Follow-up stored it, and it
   showed as a dead link, Closed, until its files were edited by hand. Guarded by `tests/register-pr-slug.test.ts`.
