raw: 100
gzip: 530

With two hosts or more, the Telegram and Slack cards in Settings set up the Assistant's host: which hosts there are and whether each can be reached (client/assistant-host.ts), a call that never falls back to another host (client/fleet.ts), a card for a line another host still has, and eight sentences. Only the app sees every host, so this can't come from a worker.

Measured twice on 2026-12-24 with the same client code: +4,038 raw / +1,293 gzip against main 464a1981, and +4,052 raw / +1,627 gzip on main with every PR queued before it. The shared allowance is 4,096 / 1,280, so the larger gzip is 347 past it; the rest is some room on each, since the size moves with the base.
