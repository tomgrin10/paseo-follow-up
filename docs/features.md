# Everything Follow-up does

The [README](../README.md) is the short version. [Using Follow-up](guide.md) goes through setup and daily use. This page
is the long list, part by part. Screenshots use invented workspaces, people and pull requests.

- [Every workspace in one place](#every-workspace-in-one-place)
- [Automatic follow-ups](#automatic-follow-ups-through-merge-deploy-and-after)
- [Every pull request you're on](#every-pull-request-youre-on)
- [One list of what needs you](#one-list-of-what-needs-you)
- [The Assistant](#an-assistant-that-knows-all-of-it)
- [Cards, and asking agents](#agents-show-their-work-and-you-can-ask-them)
- [Catch up](#catch-up)
- [What it never does on its own](#what-it-never-does-on-its-own)
- [On the pull request's page in Chrome](#on-the-pull-requests-page-in-chrome)
- [Works well with](#works-well-with)

## Every workspace in one place

All your workspaces, across every project, on one screen. Each shows its state, a one-line summary, what each agent
is working on now, and the Linear issues, Slack threads and docs it's about. It's on Home, or always open as Paseo's
sidebar, with your pinned workspaces on top and status counts you tap to filter. Display → Active hides workspaces
idle for longer than a day, week or month, unless they need you. Filter to one project, or with several hosts to one
host, and every list, count and Catch up shows only its work, with one quiet line saying how many need you elsewhere.
Mark a workspace important and its rows lead Needs you. Follow-up takes one sidebar row, with buttons for Catch up,
Dispatch, Pull requests and Settings (choose A row each under Settings → Display → Sidebar for four rows), and on
Paseo 0.21 Use it, in the same place, makes it the whole sidebar in one click.

Running Paseo on more than one machine? Follow-up acts as one across them. Home, Catch up, the sidebar and every count
are one list across your hosts, and each row acts on its own host. There's one Assistant, on one host (its header says
which); that host alone writes today's message, reads your sources and runs AI priority and PR statistics, while the Assistant still
sees and reaches the work on every host. Your settings are the same everywhere: change one on any host and the others
follow, with one card to pick from if two hosts were set up differently before. Settings → General starts with a Hosts
card: each host's Follow-up version and what its update is doing, with Update per host and Update all to bring every
host to the same version (each still installs when its own agents are idle). Dispatch has a Host row to pick which
machine new work starts on, starting where you last did, and Follow-up activity adds up the model use of every host,
naming any host it couldn't count and why. Agents get the same through their tools.

<img alt="Follow-up as Paseo's sidebar: status counts under the filter, the Assistant and two pinned workspaces on top, then Needs you" src="screenshots/follow-up-notes-260-sidebar.png" width="321">

Each workspace's Follow-up panel, beside its chat, shows what needs you, its PRs and tasks, and the repairs it sent.
A new workspace view is in beta: one list of everything in the workspace, what needs you first, and the item you pick
open whole beside it; on a phone, Needs you sits under a row of tiles. Turn on New workspace overview in
Settings → Display.

Dispatch starts new work from a Linear issue, a link or a sentence: Follow-up makes the workspace, starts the agent and
tracks it. Pick an action and Dispatch closes at once, with a toast to open the workspace or undo.

## Automatic follow-ups, through merge, deploy and after

Before the merge, failed checks, merge conflicts and review comments go back to the agent that made the PR by
themselves. Agents keep their answers to review comments for you: one card per pull request shows them all, and you
send them. In Settings → Pull requests you can let agents reply on their own, have them only fix, or turn it off. Workflows in Settings → Pull requests → How they ship bundle that with the merge
method and review, one per repository, and a repository you can't merge in never asks you to. After it, the tasks an agent recorded come due when the PR merges, when it's deployed, a set number of days
later or at a time you pick, and go back to the agent that owns them: verify it in production, reply in the Slack
thread once it's live, check the numbers again next week. A task nobody touched for two weeks asks you once, in one "Still needed?" row for all of them: Keep or Drop each, or press × to hide the row for 2 weeks or stop it asking. None is dropped without your answer. Work isn't done when the agent stops, or even when the PR merges. Merging
and answering stay yours: see [what it never does on its own](#what-it-never-does-on-its-own).

## Every pull request you're on

The Pull requests page lists every open PR you author or review, on GitHub and GitLab, in sections by what each needs
from you: your review, a fix, a merge. **Review** on Needs your review, or the R key,
opens everything that waits for you, one after another: comment on a line of code or suggest a change, approve or ask
for changes, and the next one opens. Undo takes a review back for 8 seconds. Reviewing one after another is for GitHub;
merge requests on GitLab you review on their own page.

Pick one and its description, conversation, checks and changed files open beside
the list, the files as a list or a folder tree with the changed words marked in each patch. Approve, merge, turn on
auto-merge or add reviewers from a row or for a whole selection, with Undo where it can be undone, and Send fix hands a
tracked PR's waiting fixes to its agent in one click. Comment on the description, or draw a box on one of its images,
and send it all as one review: on GitHub each comment is its own thread the author can resolve, shown back in place in
the description, and a press on any quote takes you to its text. Add your own sections from search words, and drive it all from the keyboard.

Hover a PR link anywhere in Follow-up to preview it beside what you're reading: status, checks, reviews and
description. Turn on Group by stack and each stack's PRs sit together, connected, inside your sections; Copy stack
copies them as a list of links for Slack or Linear. Merge uses your repository's merge queue, GitHub's, Graphite's or
one that takes a label: add a whole stack, see where it stands, and take it out again. Rerun failed checks from any
PR's row, its Needs you card or a whole selection; a cancelled check never reads as failed. ⌘⇧C copies the open PR's
link: its Graphite page where the repository ships through Graphite, with Copy GitHub link in its menu.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/follow-up-prs-dark.png">
  <img alt="The Pull requests page: PRs in sections by what each needs from you, Approve and Merge on the rows, and one PR's description open beside the list" src="screenshots/follow-up-prs-light.png">
</picture>

PR statistics show who opens, merges and reviews pull requests, and how long reviews take. They are off until you turn
them on for a repository, in Settings → Pull requests.

## One list of what needs you

Questions, failed checks, reviews and merges from every workspace, in one list. Turn on AI priority in
Settings → Agents and it is ordered by what your Linear issues, Slack mentions and review requests say matters most. News sits in a quiet Updates group under it (a turn you
asked for that finished, a merge, an answer to your question): it never counts toward the badge, and one Read clears
it. Agents ask for decisions as cards with lettered options and a recommendation, so you answer in seconds without
opening the chat or loading its context.

Answer a question right from its row, with a few seconds to Undo. When an agent needs a secret, like an API key, paste
it into its row or its card in the agent's chat: it's saved to a file on the agent's machine, and the agent only gets
the path. A command an agent asks you to run has **Run**: it runs on the card, in a terminal you can type in, and the
agent hears how it ended. It also gets what the command printed, unless you switch that off on the card or it was a
sign-in. Run needs Paseo 0.21 or newer, zsh or bash 4.4 or newer, and a workspace on the computer Paseo is connected to. Everywhere else
the card has Copy and Open in terminal, which types the command into a terminal tab for you to check and run. A text you need to send yourself sits whole on the item, with Copy text. Every item takes a reply,
in words or just an image. Images need an agent whose provider takes them; the field tells you before you send. When an
agent's conversation is full, Compact and continue makes room and sends again what it couldn't read. Images in those
messages aren't sent again, and very long text is cut.

Finished work leaves on its own terms: once every PR merged or closed, no agent is at work, nothing is armed or
unanswered and git holds nothing unsaved, a workspace reads Finished and joins Ready to archive, where Archive N
clears them all after one confirm without waking any agent. Every other idle row says in one line what keeps it. Want
a second look first? Turn on the weekly archive review (off by default) in Settings → Agents: AI reads the finished
workspaces' chats, git and PRs, and one row in Needs you opens to what is proven safe, what has loose ends and what it can't prove.
Archive or keep each one, or archive all the proven ones at once; it never archives by itself.

Your other Paseo plugins can put what they need from you in Needs you too, one row each with a button that fixes it.
Using the Progress plugin? Its runs show on the agent's line, and its questions and stuck tickets land in Needs you,
answerable right there.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/follow-up-frame-home-dark.png">
  <img alt="Home: every workspace grouped by what it needs from you, Needs you first, with Billing retries' decision open beside the list as lettered options, A recommended" src="screenshots/follow-up-frame-home-light.png">
</picture>

## An Assistant that knows all of it

One agent with every workspace's context. Ask it anything from Home's search box, like "what's blocked on review?",
and it answers or passes your words to the agent doing the work. Bigger jobs run in their own workspace, and it tells
you when they finish. What it needs from you is listed at the top of its panel. It can re-rank the inbox too. Each
morning it has a message for your day: what changed since yesterday and your main tasks, each a click from its
workspace. Set up has it find the tools your agents can already reach, on Claude Code, Codex or Pi, and test each with
one read. Linear, Slack and your calendar connect from one card, in Settings → Connections or its chat, that turns green
once Follow-up can read them. Today's message shows the sources it read as logos, red or amber when one failed or
needs a sign-in, and every item in it shows what it's based on, one click away.

You can also talk to it from your phone, on Slack or Telegram, with text, voice notes or images. Settings → Connections
sets up either one step by step: your own Slack app, with a button that opens Slack with it filled in, or a Telegram
bot made with BotFather. Each token is checked as you paste it, and Slack answers only you. Everything you write there
goes to the Assistant, in any thread. It does the talking: it asks the right agent and tells you what matters in its
own words, and a decision comes with a button per option. On Telegram, agents can send you pictures too. When it can't
answer, Follow-up says why, and after ten minutes agents' answers and decisions come to you directly. [Slack setup and
details](channels.md#slack), and how to put [the chat on your phone's home
screen](channels.md#the-chat-on-your-phones-home-screen).

Telegram bot chats are cloud chats, not end-to-end encrypted: Telegram keeps them on its servers, and the Assistant's
words go there as written, from every workspace. Only the bot token is always cut out; anything else an agent writes,
a secret included, goes as written unless a redaction rule rewrites it. Rules are off by default.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/follow-up-frame-overseer-dark.png">
  <img alt="The Assistant's chat beside Today: it says what happened since yesterday, and asks whether to release billing today or tomorrow, with two options to pick from" src="screenshots/follow-up-frame-overseer-light.png">
</picture>

## Agents show their work, and you can ask them

Screenshots, benchmarks, tables or a report an agent wants you to see show up as cards in the workspace view, and a
question that's about one links to it. Ask any agent something from its workspace view, from Home, or with /ask in its chat; the
answer stays in Your questions.

<img alt="An agent's card in the workspace view: before and after latency as bars for p50, p95 and p99, a table of endpoints with the change, and a link to a flame graph" src="screenshots/follow-up-notes-260-cards.png" width="550">

## Catch up

After a meeting or a morning away, go through everything that needs you one card at a time: answer, next, answer,
next. On the desktop or your phone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/follow-up-catch-up-phone-dark.png">
  <img alt="Catch up on a phone: one card asks whether failed card_declined charges should retry, with lettered options, A recommended" src="screenshots/follow-up-catch-up-phone-light.png" width="300">
</picture>

## What it never does on its own

- Merge, comment, add reviewers, mark a pull request ready or archive. Those take your click or your word. In Settings →
  Pull requests you can let agents take some of these steps by themselves.
- Answer a question for you.
- Wake a resting agent just to read it. It reads the transcript on disk instead.

Everything it adds can be turned off, and off means off: Settings → General → Help → What Follow-up reads and changes lists it all;
Settings → Display has what it adds to your chats (the pill, its cards in chats, agent cards, questions you ask
in chat) and where it shows; Settings → Agents has what Follow-up does by itself: sending fixes to agents, keeping tasks moving, the nudge to
say what an agent needs, and prompt approvals for agents in Bypass or Full access (off on a new install). Under it are
Follow-up's own agents, the jobs that use your model usage on their own (Summaries, AI priority, which starts off on a
new install); press a job's model to see what it costs. Big features have one switch at the
top of their settings: Dispatch and Sources off stop everything they run and show, and keep their settings for later.
The search field on top of every settings screen finds any setting by its words, even typed on the wrong
keyboard layout.

Follow-up activity (Activity on Home) is one page for what it does on its own: whether it's healthy, what runs and
when, what it did and what it cost, GitHub requests included. When a GitHub limit runs low, your clicks go first.

It runs on your machine with your own GitHub or GitLab sign-in. [Data and access](data-access.md) says exactly what it reads and
writes.

## On the pull request's page in Chrome

Add the [Send to Paseo](https://chromewebstore.google.com/detail/send-to-paseo/blflbbgkckbabbkoigpocilbkkmfijfg)
Chrome extension and a pull request on GitHub or Graphite shows the workspace that owns it and what it needs, like
"Needs you · Merge ready". **Open** jumps to its agent in Paseo, or send that agent an instruction from the same popup.
Follow-up can also switch Graphite's **Merge when ready** through it, after you confirm in Chrome. Setup has a page for it,
and Settings → Display has the same: one click installs the plugin, then add the extension and pair it, and each
step says whether it's done and what's next. This optional setup installs and starts the `send-to-paseo` package from npm, only after you
click Install or approve an agent's request.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/follow-up-send-to-paseo-dark.png">
  <img alt="Send to Paseo open on a GitHub pull request: a Workspace for this PR section with Follow-up's icon, the workspace webhook-retries marked Needs you · Merge ready · agent idle and an Open button, and below it a box to send the agent an instruction" src="screenshots/follow-up-send-to-paseo-light.png">
</picture>

## Works well with

Follow-up works fully on its own. Three more Paseo plugins make it nicer to use, and setup's last page (also in
Settings → General) installs each with one click through Paseo's own plugin install:

- [Navigator](https://paseo.sh/plugins/tomgrin10/switcher): back and forward between Follow-up's pages, pull requests
  and workspaces, from arrows at the top of the sidebar, your mouse's side buttons or the keyboard.
- [Smart Session](https://paseo.sh/plugins/tomgrin10/smart-session): long-running main agents save their task state and
  compact at a safe point, so they keep their place; its Session Guard pauses them at your plan's limit and resumes
  them after the reset.
- [MCP Proxy](https://paseo.sh/plugins/lerenn/mcp-proxy), by lerenn: one place to connect and sign in to Linear, Slack
  and other tools, for all your agents. It shows once Paseo's plugin list has a version that installs.

A plugin you already have doesn't show, and nothing asks again. With the
[Dictation](https://github.com/tomgrin10/paseo-dictation) plugin, Follow-up's text boxes get a mic too: answers,
notes, replies, Ask and Dispatch, transcribed on your machine.
