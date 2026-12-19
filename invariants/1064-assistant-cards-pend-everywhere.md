1064. **Every Assistant card that asks pends everywhere** (`assistant-cards-pend-everywhere`). Which of the Assistant's
   cards wait on the developer is one list, `OVERSEER_ASK_KINDS` (a decision and an action) in `shared/overseer.ts`.
   The pinned Assistant row says "Asks you" on Home, the sidebar view and phones exactly while `overseerAsk` holds (an
   open card of an asking kind, still flagged and not snoozed; Dismiss, Later, Done or an answer end it), through
   `overseerRowState`; the panel draws its card through `overseerCard` from the same list. No surface checks a card
   kind or sets the "asks" state on its own. The Assistant still stays out of Needs-you counts. 2026-12-18, #999: an
   open action showed its card in the panel while the row stayed idle, because the row checked decisions only.
   Guarded by `tests/overseer.test.ts` (`assistant-cards-pend-everywhere`).
