995. **An open ask is said at the turn's start** (`an-open-ask-is-said-at-the-turn-s-start`).
   When the developer writes to an agent whose card still asks (its linked questions, or the card itself as `card`),
   the agent hears it at the turn's start, never from a turn-end continuation: the worker keeps the card's open asks
   in `hook-state/asks-<agent>.json` (`server/replied-open.ts`; written when the card opens, pruned as questions
   settle, removed when the card settles), and the UserPromptSubmit hook adds one line (`openAskLine`, about 30
   tokens) when the prompt is the developer's own words (`developerPrompt`). The Stop hook never names an open ask
   (`turnEndDecision` drops `stillOpen` for `trigger: "hook"`): it can't tell "didn't answer" from "forgot to record",
   so a turn-end check fires after every message, and a continuation's reply becomes the turn's last message, which
   Paseo shows while folding the agent's real answer under "View turn details". Only a provider without hooks still
   hears it at the turn's end (`stillOpenLine`), since nothing is said at its start. A developer reply to an asking
   card still counts as a changed report for the needs_you nudge (Q235). 2026-12-17, issue #928: "Claude answers,
   then the Stop hook makes it reply again ... Paseo shows that second reply and hides the real answer under 'View
   turn details'. Happens on every message until I answer the question." Guarded by
   `tests/open-ask-at-turn-start.test.ts`, `tests/brief.test.ts` and `tests/replied-keeps-question-open.test.ts`.
