<img src="https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/assets/icon.png" width="80" height="80" alt="Follow-up icon">

# Follow-up

[![npm version](https://img.shields.io/npm/v/paseo-follow-up?style=for-the-badge&color=cb3837)](https://www.npmjs.com/package/paseo-follow-up)
[![npm downloads](https://img.shields.io/npm/dm/paseo-follow-up?style=for-the-badge&color=cb3837)](https://www.npmjs.com/package/paseo-follow-up)
[![Paseo](https://img.shields.io/badge/Paseo-%E2%89%A5%200.15.0-8A63D2?style=for-the-badge)](https://paseo.sh/plugins/tomgrin10/follow-up)
[![License](https://img.shields.io/github/license/tomgrin10/paseo-follow-up?style=for-the-badge&color=2563eb)](LICENSE)

**Every agent, one inbox.**

With a few coding agents at work, you open chat after chat to see which one needs you. Follow-up is a
[Paseo](https://paseo.sh) plugin that does that for you. Ask its Assistant what needs you, or look at one list. Answer
right there, and your agents go on.

<img alt="Follow-up: Every agent, one inbox. Home lists every workspace by what it needs from you, with an agent's question and its lettered options open beside the list" src="https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/docs/screenshots/follow-up-slide-1-cover.png">

<!-- film: the new poster and link replace the next line -->
[![Follow-up in 36 seconds: Home, Catch up, automatic follow-ups, the Assistant](https://cdn.jsdelivr.net/gh/tomgrin10/paseo-follow-up@1bb255922d5fe15ba5090b2aed42dace8597b455/docs/screenshots/follow-up-demo-v2-poster.png)](https://cdn.jsdelivr.net/gh/tomgrin10/paseo-follow-up@1bb255922d5fe15ba5090b2aed42dace8597b455/docs/screenshots/follow-up-demo-v2.mp4)

## Install

```sh
paseo plugin install npm:paseo-follow-up
```

Then open **Follow-up** in Paseo's sidebar. Setup takes about two minutes, and you can skip it.

You need Paseo 0.15 or later and Node 22+ on the machine Paseo runs on. It works with any agent Paseo runs. For pull
requests, sign in to the GitHub CLI (`gh`) there, or to the [GitLab CLI](docs/gitlab.md) (`glab`).
[More on installing](docs/guide.md#install): Paseo's plugin list, updates, running from source, uninstalling.

## Ask the Assistant

<img alt="The Assistant's chat. Asked What needs me?, it says 3 things need you. Billing retries: which failed charges should retry? Webhook signing: #270 is approved and every check passed. Merge it? SSO login: nobody reviews #195 yet. Ask Dana? The answer, Only network failures, merge #270, and yes, ask Dana, goes to the right agents, and the merge needs one more yes on its card" src="https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/docs/screenshots/follow-up-slide-assistant.png">

The Assistant is one agent that knows what all your other agents are doing. Ask it "What needs me?" or "Is the export
done?" and it tells you. Tell it what you decided and it passes your words to the right agent. For bigger work it opens
a workspace with an agent of its own, and tells you when that is done.

When it needs your decision, it puts a card in front of you, and one press does what the card says. Each workday it
writes you a short message: what changed since yesterday and what to do first. Connect
[Slack or Telegram](docs/features.md#an-assistant-that-knows-all-of-it) and you can do all this from your phone. Telegram
keeps those chats on its servers.

## See everything that needs you in one list

<img alt="Five agents, each at another moment: Audit log export is working. Billing retries asks which failed charges should retry, with two answers to press. Search filters is working on 1 repair. Webhook signing is ready to merge. Dark mode tokens is finished" src="https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/docs/screenshots/follow-up-slide-needs-you.png">

Home shows all your workspaces, sorted by what they need: an answer, a review, a merge, or nothing for now. Agents ask
with a few answers to pick from and say which one they recommend, so you can often decide without opening the chat. Paseo on
several computers? It's still one list.

Back from a meeting? **Catch up** shows you one card after another until nothing is left, on your computer or your phone.

## Review without leaving

<img alt="A review in Follow-up: the pull request Retry failed webhook deliveries with backoff, its changed code with a comment on one line, Approve above it, and the other pull requests that wait for a review beside it" src="https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/docs/screenshots/follow-up-slide-review.png">

Press **Review** on the Pull requests page to go through everything on GitHub that waits for your review. Read the code, comment on a
line or suggest a change, then approve or ask for changes, and the next one opens. Undo takes a review back for 8
seconds.

The same page has all your other open pull requests, sorted by what each needs. Merge, add reviewers and rerun failed
checks there, one at a time or many at once.

## Problems go back to the right agent

<img alt="An agent's chat: Follow-up sent a message, Fix required checks on example/app#188: test, and the agent is running the tests" src="https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/docs/screenshots/follow-up-slide-repairs.png">

When a check fails, a merge conflict comes up or a reviewer comments, the agent that opened the pull request gets it and
fixes it. You don't copy anything. After the merge, Follow-up keeps what is still open, like checking it in production
or answering the person who asked, and brings it back to the agent when it's time.

## Run a command right on the card

<img alt="A card in an agent's chat: Add the index to the live database. The command ran in a terminal on the card: it asked whether to go on, got a y, and says the index is live" src="https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/docs/screenshots/follow-up-slide-run.png">

Some commands only you can run. When an agent asks you for one, press **Run** on its card. It runs right there, you can
type in it, and the agent sees how it ended.

## What stays yours

- Agents ask you before they merge, comment, add reviewers or mark a pull request ready, unless you allow it in
  Settings → Pull requests.
- Follow-up doesn't answer questions for you, and it doesn't merge or archive by itself.
- It doesn't wake a resting agent just to read it.
- It runs on your machine with your own sign-ins. [What it reads and writes](docs/data-access.md).

You can turn off everything it adds, in Settings.

## More

- **Start new work** from a Linear issue, a link or a sentence, with **Dispatch**.
- **See results as cards:** screenshots, tables and charts from your agents, next to their chat.
- **On GitHub, too:** the [Send to Paseo](docs/features.md#on-the-pull-requests-page-in-chrome) Chrome extension shows on a
  pull request which agent owns it.
- **GitLab:** [merge requests](docs/gitlab.md) are followed like pull requests.
- **Other plugins:** [what works well with Follow-up](docs/features.md#works-well-with).

[Everything Follow-up does](docs/features.md) is the whole list.

## Docs

- [Using Follow-up](docs/guide.md): install, setup, daily use, settings, updates and upgrading.
- [Everything Follow-up does](docs/features.md), part by part.
- [GitLab merge requests](docs/gitlab.md) and [the Progress plugin](docs/progress.md) with Follow-up.
- [CHANGELOG.md](CHANGELOG.md): release notes.
- [AGENTS.md](AGENTS.md): how it's built and how to work on it.

Questions or bugs: ask any agent in Paseo to "report a bug about Follow-up", or
[open an issue](https://github.com/tomgrin10/paseo-follow-up/issues/new/choose).

Follow-up is built with Follow-up. I made it to keep up with my own agents: a month after the first commit it had 300
merged pull requests, almost all of them by agents working side by side.

## Credits

Ideas borrowed, with thanks, from [Progress](https://github.com/stevecastaneda/paseo-plugins/tree/main/progress) by
Steve Castaneda (questions with lettered options; MIT, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)) and
[Better Paseo](https://github.com/RoundRedDot/better-paseo) by RoundRedDot (the grouped Home list), and
[Blind Secrets](https://paseo.sh/plugins/grigoreo-fox/blind-secrets) (agents asking you for a secret).

<!-- other-plugins:start (generated from paseo-plugin-kit's other-plugins/plugins.mjs; refresh with `npm run readme:other-plugins`) -->

<!-- prettier-ignore-start -->

## Other plugins

| | Plugin | What it does |
| --- | --- | --- |
| <a href="https://paseo.sh/plugins/tomgrin10/attach-secrets"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-attach-secrets/main/assets/icon.png" width="32" height="32" alt=""></a> | [Attach Secrets](https://paseo.sh/plugins/tomgrin10/attach-secrets) | Give an agent a key or password without pasting it into the chat. |
| <a href="https://paseo.sh/plugins/tomgrin10/edit-messages"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-edit-messages/main/assets/icon.png" width="32" height="32" alt=""></a> | [Changed my mind](https://paseo.sh/plugins/tomgrin10/edit-messages) | Edit and delete messages you already sent; the agent gets a short correction. |
| <a href="https://paseo.sh/plugins/tomgrin10/defer"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-defer/main/assets/icon.png" width="32" height="32" alt=""></a> | [Defer](https://paseo.sh/plugins/tomgrin10/defer) | Send a message to an agent later: after a delay, at a set time, or when your usage resets. |
| <a href="https://paseo.sh/plugins/tomgrin10/dictation"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-dictation/main/assets/icon.png" width="32" height="32" alt=""></a> | [Dictation](https://paseo.sh/plugins/tomgrin10/dictation) | Dictate with a local model, and never lose a recording. |
| <a href="https://paseo.sh/plugins/tomgrin10/switcher"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-switcher/main/assets/icon.png" width="32" height="32" alt=""></a> | [Navigator](https://paseo.sh/plugins/tomgrin10/switcher) | Back and forward through the workspaces, sessions and pages you visited. |
| <a href="https://paseo.sh/plugins/tomgrin10/voice"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-by-voice/main/assets/icon.png" width="32" height="32" alt=""></a> | [Paseo by voice](https://paseo.sh/plugins/tomgrin10/voice) | Talk with one of your agents in the ChatGPT or Claude app, when your hands are busy. |
| <a href="https://paseo.sh/plugins/tomgrin10/slack"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/assets/icon.png" width="32" height="32" alt=""></a> | [Paseo for Slack](https://paseo.sh/plugins/tomgrin10/slack) | Write to your agents from Slack, and get their answers in the thread. |
| <a href="https://paseo.sh/plugins/tomgrin10/send-to-paseo"><img src="https://raw.githubusercontent.com/tomgrin10/send-to-paseo/main/plugin/assets/icon.png" width="32" height="32" alt=""></a> | [Send to Paseo](https://paseo.sh/plugins/tomgrin10/send-to-paseo) | Start an agent on the GitHub or Graphite pull request you're looking at. |
| <a href="https://paseo.sh/plugins/tomgrin10/smart-session"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-smart-session/main/assets/icon.png" width="32" height="32" alt=""></a> | [Smart Session](https://paseo.sh/plugins/tomgrin10/smart-session) | See when your plan runs out, and let agents compact themselves at a safe point. |
| <a href="https://paseo.sh/plugins/tomgrin10/transcript-search"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-transcript-search/main/assets/icon.png" width="32" height="32" alt=""></a> | [Transcript Search](https://paseo.sh/plugins/tomgrin10/transcript-search) | Find what was said in any past session, on every connected host. |
| <a href="https://paseo.sh/plugins/tomgrin10/transfer"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-transfer/main/assets/icon.png" width="32" height="32" alt=""></a> | [Transfer](https://paseo.sh/plugins/tomgrin10/transfer) | Copy or move a workspace to another host, with its history and conversations. |
| <a href="https://paseo.sh/plugins/tomgrin10/vitals"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-vitals/main/assets/icon.png" width="32" height="32" alt=""></a> | [Vitals](https://paseo.sh/plugins/tomgrin10/vitals) | CPU, RAM and disk meters, and how much memory each agent uses. |

<!-- prettier-ignore-end -->

<!-- other-plugins:end -->

## License

[MIT](LICENSE) © 2026 Tom Gringauz.
