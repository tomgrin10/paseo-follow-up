987. **Every developer turn has a disposition** (`every-developer-turn-has-a-disposition`). A main agent's turn that the
   developer started with a request ends as a task or as "answered in this turn". When the turn called no
   `update_obligation`, `ask_question`, `note_question`, `record_answer` or `sync_workspace` `answered`, and handed off
   nothing whose brief names an open task, the Stop hook adds one line naming the turn: record it with
   `update_obligation` `fromTurn`, or say the turn answered it with `sync_workspace` `answered`. Not a request, so no line:
   another agent's message, Follow-up's own text, a Needs-you Done click, an acknowledgement, a short status or opinion
   question (`developerAsk`). The line asks for a record and never reads as stop, halt or pause (`NOT_A_STOP`). A hand-off
   with no task id still gets it: that is how asks were lost. One ask, one task: a task that already holds another
   developer turn says so in the `update_obligation` reply. Nothing is sent to an idle agent. Off with the feature
   `turn-dispositions`. Dry run first, on by default (`turn_dispositions.dry_run`): the agent hears nothing, the line
   and the turn's open-work signals go to `turn-dispositions.jsonl` for the shadow, and the turn still joins the pending
   list the compaction check reads; `dry_run: false` says it. 2026-12-16 (long-agents design, cause 9): asks acknowledged in chat or handed off untracked never
   became tasks, or became them days later. Guarded by `tests/turn-disposition.test.ts`.
