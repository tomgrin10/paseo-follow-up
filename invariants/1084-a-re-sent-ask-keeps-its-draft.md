1084. **A re-sent ask keeps its draft** (`a-re-sent-ask-keeps-its-draft`). What the developer picked or typed on a card
   (a question's pick and note, a brief-only decision's words, the card's Reply) survives the agent re-stating the same
   ask, the card re-rendering, moving, remounting and the data refreshing. A draft goes only on Send, an explicit
   Cancel, or when what it answers is over (`draftsToDrop`, `shared/question-draft.ts`): a tracked question's draft when
   that question is answered, withdrawn or removed, whatever the brief around it says; a brief-only decision's and the
   Reply's when the developer settled that card, and then only drafts written on that brief or an older one (each such
   draft carries the brief it was written on, `on`, the daemon's time on both sides, so a device clock behind or ahead
   of the daemon's changes nothing). A send clears only what was drafted before it started. A brief that is merely no
   longer the open one (superseded: the agent kept going or re-stated the ask) drops nothing. Brief-only decisions key by
   what they ask, their words and options in order (`decisionDraftKey`, so a kept pick never changes meaning) and the Reply by the card's ask (`cardReplyKey`), never by the brief's id. Every
   surface that re-reads an agent's brief per inbox change keeps the last one on screen until the new read lands
   (`keepAgentBrief`, `shared/brief.ts`), so the card never blinks out and back; a card kept mounted for a newer brief drops what it drew for the old one
   (answered, Done) and re-reads its live check at once. A re-sent identical ask leaves its
   Needs-you row's group, key, time and place unchanged. 2026-12-19, the developer: "When I'm answering a needs you card
   in the card itself, sometimes the card disappears and appears again, because the agent continues working and bumps
   it up again, but I lose all my text I wrote". Every superseded card still on screen cleared its decisions' drafts,
   the question's shared draft with them. Guarded by `tests/draft-survives-reask.test.ts`,
   `tests/reask-keeps-row.test.ts` and `INVARIANTS` (`a-re-sent-ask-keeps-its-draft`).
