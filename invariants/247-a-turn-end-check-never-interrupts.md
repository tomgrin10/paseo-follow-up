247. **A turn-end check never interrupts** (`a-turn-end-check-never-interrupts`, `our-send-is-never-the-developer-s-stop`).
   A queued turn-end check (`turn-end:<agent>`, a provider without the hook, `server/turn-end.ts`) is about one turn: it
   never goes into a running turn (Paseo steers a message in and force-cancels a turn that doesn't settle within 2 s),
   and once the agent started a newer turn it is dropped, since that turn's own end is checked (`turnEndDelivery`, in
   the queue's `message` channel; by turn id, or, for a turn end Paseo reports without one, by a turn started after
   the check was queued). The newer turn's end is told from our message's reply by its prompt, never by the send alone:
   a prompt with a check in any of its joined parts is our message, when the queue sent one under that message's id
   (`TurnEndDeps.joined`): a check the developer pasted into their own message is their turn
   (`tests/newer-turn-is-checked.test.ts`). A cancel that follows Follow-up's own send to that agent within `OUR_SEND_CANCEL_MS`
   reads as `replaced`, never the developer's Stop (`ourSendCanceled`, `MessageQueue.lastSendTo`), even before the
   newer turn is seen. A turn that began after that send is the one it started, so a Stop there is a person's and holds,
   however soon (2026-12-24: within 15 s of our send it read as ours, and Follow-up went on). 2026-12-03 harness: the
   check went into the developer's next turn, Paseo force-canceled it, the newer turn wasn't visible yet, and the
   workspace was held with "You stopped the main agent". Guarded by `tests/turn-end-never-interrupts.test.ts`
   ([docs/workspaces.md](docs/workspaces.md), [docs/hooks.md](docs/hooks.md)).
