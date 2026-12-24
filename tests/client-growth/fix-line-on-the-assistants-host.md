raw: 100
gzip: 90

With two hosts or more, the Telegram and Slack cards in Settings set up the Assistant's host: which hosts there are and whether each can be reached (client/assistant-host.ts), a call that never falls back to another host (client/fleet.ts), a card for a line another host still has, and eight sentences. Only the app sees every host, so this can't come from a worker.

Measured on 2026-12-24 against main 36c710c6f: +4,038 raw / +1,307 gzip. The shared allowance is 4,096 / 1,280, so gzip is 27 past it; the rest is a little room on each.
