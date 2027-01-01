# Follow-up

**Every agent, one inbox.**

With a few coding agents at work, you open chat after chat to see which one needs you. Follow-up does that for you. Ask
its Assistant what needs you, or look at one list. Answer right there, and your agents go on.

## What it does

- **An Assistant that knows all your agents.** Ask it "What needs me?" and it tells you. Tell it what you decided and it
  passes your words to the right agent, or opens a workspace for bigger work. Its questions come as cards: one press
  does what the card says. Each workday it writes you what changed and what to do first. Connect Slack or Telegram to
  talk to it from your phone.
- **One list of what needs you.** All your workspaces, sorted by what they need: an answer, a review, a merge, or nothing
  for now. Agents ask with a few answers to pick from and one they recommend. Catch up shows you one card after another.
- **Reviews without leaving.** Press Review and go through every GitHub pull request that waits for you. Comment on a
  line, suggest a change, approve, and the next one opens. Merge, add reviewers and rerun checks on the same page.
- **Problems go back to the right agent.** Failed checks, merge conflicts and review comments go to the agent that
  opened the pull request. Tasks it noted for after the merge come back to it when it's time.
- **Commands on the card.** When an agent needs you to run something, press Run. It runs right there, and the agent sees
  how it ended. On Paseo before 0.21 you copy the command.
- **New work** starts from a Linear issue, a link or a sentence, with an agent of its own.
- **Your setup:** agents on Claude Code, Codex, OpenCode, Pi, Copilot, Cursor and more, GitHub and GitLab, one computer or
  several.

Agents ask you before they merge, comment or add reviewers, unless you allow it in Settings. Follow-up never answers a
question for you, and never merges or archives by itself.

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
