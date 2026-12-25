# Follow-up

**Every agent, one inbox.**

Your agents work in parallel. Your attention doesn't. Agent tools are organised around chats you visit one by one;
Follow-up is organised around your attention instead. The work comes to you, in one place, ranked.

## What it does

- **Every workspace in one place.** Every project and Paseo host on one screen, each workspace with its state, a
  summary, and the issues, threads and docs it's about. Finished ones wait to be archived, with an optional
  weekly AI review.
- **One inbox of what needs you, ranked by AI.** Questions, failed checks, reviews and merges in one list. Agents ask
  for decisions as cards with lettered options and a recommendation, answered in seconds. Your other plugins can
  ask there too. Compact and continue frees a full conversation.
- **Automatic follow-ups, through merge, deploy and after.** Failed checks, conflicts and review comments go back to
  the agent that made the PR. After the merge, its tasks come due when the PR deploys or on a set day.
- **Every pull request you're on,** GitHub and GitLab, on one page sorted by what each needs from you. Approve, merge
  and review there, or preview any PR link on hover. Merges use your merge queue, also one that takes a label.
- **Dispatch starts new work** from a Linear issue, a link or a sentence, in a workspace with its own agent.
- **An Assistant that knows all of it.** Ask it anything from Home, or from your phone on Slack or Telegram, set up in
  Settings. It answers, or asks the right agent and tells you what matters. Each day it has a message for you: what
  moved and your main tasks.
- **Catch up** after a meeting or a morning away, one card at a time.
- **PR statistics** show who opens, merges and reviews PRs, and how long reviews take.
- **Any provider:** agents on Claude Code, Codex, OpenCode, Pi, Copilot, Cursor and more get every Follow-up feature.

It never merges, requests reviewers, archives, answers a question for you or wakes a resting agent on its own.

## Updates

Follow-up tells you when a new version is out, and you install it. It never updates on its own unless you
turn on Install automatically in Settings. Off there stops the regular checks.

A copy from Paseo's plugin list gets only versions that list has reviewed. For betas and newer ones press **Move to npm** in Settings.
Copies on 2.10 or older move to npm once.

Follow-up checks each version's npm provenance and hash, watches it ten minutes and goes back to the old version if
it fails. That then comes from npm; the list no longer has it. Your data stays.

## Requirements

You need Paseo 0.15 or later and Node 22+ on the machine Paseo runs on. A signed-in GitHub CLI there is optional and
turns on the PR features; a signed-in GitLab CLI does the same for GitLab merge requests. Then open Follow-up in Paseo's sidebar: a two-minute setup covers the rest.

The optional Send to Paseo setup installs and starts the send-to-paseo package from npm, only after you click Install
or approve an agent's request.

It runs on your machine with your own sign-ins.
[What it reads and writes](https://github.com/tomgrin10/paseo-follow-up/blob/main/docs/data-access.md).
