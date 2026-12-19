1067. **Bots and the author are never a PR's reviewers** (`reviewers-are-people`). A PR has reviewers when a team is
   requested, or a person who is neither a bot nor the PR's author is requested or has reviewed. A bot is GitHub's
   `Bot` type, or a login ending in `[bot]` when the type is missing (`shared/bot.ts`, the same rule PR statistics use).
   One rule (`countsAsReviewer` / `hasReviewers` in `shared/reviewers.ts`) answers it everywhere: Add reviewers'
   refusal ("has reviewers"; the page's button and `pr_batch` share it), the "No reviewers yet" section and its
   one-click preset, the Home card's "asked" and "+N" lines, and `list_prs needs_reviewers` (`noReviewers`; a requested
   bot no longer makes the tracked read incomplete). Bot reviewers may still be listed on a PR; they just never count.
   2026-12-18, Tom: Add reviewers refused two PRs with "has reviewers" when the only reviews were from AI review bots
   and from the author. Guarded by `tests/reviewers-ignore-bots.test.ts` (written first) and `tests/reviewers.test.ts`.
