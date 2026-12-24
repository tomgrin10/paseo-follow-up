1309. **A full conversation is compacted, never retried** (`a-full-conversation-is-compacted-never-retried`). Once a
   conversation is longer than its model reads, every prompt fails the same way, so no card, tool or automatic send
   offers a plain retry for it. The card's button compacts (`server/full-conversations.ts`), or Smart Session does it by
   itself and there is no card; never both. What the full conversation refused is in the queue's file before `/compact`
   leaves, goes once each and in order (each after the one before it shows in the chat) as who wrote it, and never as the developer's words when an agent wrote it. Only
   this press's own `/compact`, found in the chat by its ids, says how compacting went: never an older one, never another
   turn, and never a completed turn whose text says it failed (that turn, Smart Session's too, isn't the agent finishing), nor an
   error about an earlier, stopped message (invariant 1300: its turn goes on). A compaction that failed or was given up sends none of it,
   takes back a `/compact` still queued and says so; one Follow-up can't even start is given up in time too, and a message
   too long to queue goes as its beginning and says it was cut; the next try finds it in the chat again, under ids of its own press
   (else it sent nothing). Codex shows a failed one as completed with the error right behind it, so completed alone is read
   once more. Behind a completed one only an error row counts, never the provider's words alone: Claude Code can repeat its
   answer to an earlier failed `/compact` there (2026-12-24). `follow.full-conversation` tells Smart Session whether there is a card and which `/compact` was Follow-up's,
   so nothing is said or sent by both. `/compact` and a
   message sent again never share an envelope (`ref.alone`). A card saved by this version holds no new move, so an older
   one still reads it. Any other error that comes back the same after Retry doesn't offer that Retry first. 2026-12-23:
   "Prompt is too long" with a large Retry the turn; the retry failed the same way and the agent stood still for three
   hours. Guarded by `tests/a-full-conversation-is-compacted-never-retried.test.ts`; the render, `--only
   full-conversation`, presses the button on a real Paseo.
