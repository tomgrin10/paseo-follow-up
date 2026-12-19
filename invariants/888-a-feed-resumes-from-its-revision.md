888. **A feed resumes from its revision** (`a-feed-resumes-from-its-revision`). The workspaces feed's input names the
   revision the live store holds (`since`), kept current on the one input object that Follow-up's resubscribe and
   Paseo's replay after a websocket reconnect both send, so a returning subscriber gets only what changed since. A kept
   list is the worker's copy at a revision (bare entries, read stamps, revision); recalled at once, it resumes the next
   client's feed, but only when it carries this build's list fingerprint (invariant 908): a kept list another build
   made (no fingerprint, or another one) was parsed with that build's schemas, so fields it doesn't know are gone. It
   draws the first frame and is never the delta base: the feed and the poll ask for the whole list, and only that
   fresh copy is kept with its revision. 2026-12-18, PR #1045 review: a question's answer time added to the list would
   never reach a client that resumed from an older client's copy. Without a revision the worker can diff from (a restart, another host, an older worker, a list over
   the keep caps) the feed reads whole, as before. 2026-12-16, the mobile readout's #8: a reconnect resent the whole
   list (435 KB phone, 627 KB Mac) and settled 3-5 s after the new socket. Guarded by `tests/feed-resume.test.ts`.
