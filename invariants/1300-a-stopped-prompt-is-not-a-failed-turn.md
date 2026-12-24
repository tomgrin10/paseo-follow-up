1300. **A stopped prompt is not a failed turn** (`a-stopped-prompt-is-not-a-failed-turn`). "prompt_check: the turn was
   stopped before its prompt was checked" is about a message another one replaced, and it lands on the turn that goes
   on. That turn is no failure (`endsOnStoppedPrompt`, `shared/stopped-prompt.ts`): no flag, card, "Earlier ask" line,
   hold or stopped recovery, for a main agent or a subagent; the shared agent list reads it as idle, and a card an older
   version saved is dropped on start and never drawn. The message that never ran shows as "Stopped before it ran" with
   its words, Resend and the x (no Cancel: nothing sends it anyway) (`server/stopped-prompts.ts`, `MessageQueue.park`), only when it is known which one it
   was: the canceled turn's prompt in the timeline with nothing after it, or Follow-up's own send that started that
   turn. The replaced turn's cancel holds nothing in any order of events: whether a newer turn started is asked as the
   hold is written and once after (`server/turn-events.ts`). The developer's Stop, a `/compact`, a repair, a message sent again since and one nobody recorded show nothing.
   A newer turn's Stop and a hold that is already there outlive an older turn's end that is handled late (`holdOnTurnEnd`).
   Nothing sends a parked message by itself; Resend goes under a new messageId, by itself (`ref.alone`), so a /command
   stays one. Several messages stopped in one send keep their separator; too long for one queued message
   (`QUEUE_TEXT_MAX`) they get a row each, and one message that long keeps its beginning and says it was cut (`textAgain`). 2026-12-20 and 2026-12-23: "The turn
   failed: prompt_check…" stood in Needs you for turns that went on. Guarded by
   `tests/a-stopped-prompt-is-not-a-failed-turn.test.ts`; the render is `--only stopped-prompt`.
