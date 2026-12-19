954. **Catch up says what it sent** (`catch-up-says-what-it-sent`). What the developer sends a card's agent from Catch up
   (a note from the card's note box, or a More context ask) goes straight to the agent that owns the card: a note to the
   card's own agent (`noteRecipient`, never rerouted through the Assistant), an ask to the card's
   workspace main agent (invariant 48). A note is recorded before it is sent (`context.json` `notes`, invariant 36) and
   rides the message queue, whose settle marks it sent or failed. The card's footer and the More context panel say the
   newest thing sent about the card in the queue's words ("Queued", "Sent · 09:41", "Failed"), from one function
   (`sentOnCard`) and one component (`SentMarkLine`), and `catch_up_deck` gives every card the same `sent`, so an agent
   reads what the developer sees. On the phone the mark shows once: while the More context sheet is open it carries the
   mark and the footer leaves it out (`sentMarkInFooter`). A note is never a question: Your questions never lists it. 2026-11-17, the developer:
   a "sent to the agent" mark in the card's footer and its context panel, and context added in Catch up goes straight
   to the agent that owns the item, no detour through the Assistant or Overseer. Guarded by
   `tests/catch-up-sent.test.ts`.
