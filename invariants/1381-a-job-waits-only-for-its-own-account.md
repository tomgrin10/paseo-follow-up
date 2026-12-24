1381. **A job waits only for its own account** (`a-job-waits-only-for-its-own-account`). Background AI work is held by usage
   only while the account it would really run on is above `USAGE_CEILING_PCT`: the CLI login of the provider the job uses.
   Another account neither holds it nor takes it over. When that account can't be known, it waits only while every
   account of the provider is over; with no reading it runs. `accountHold` (`server/account-room.ts`) is the one place
   that decides, for every caller, with the reason and the time in one answer, so the words and `heldUntil` agree; the
   words never name an account. 2026-12-24: every background job waited for days while any Claude account was over 85%,
   though the jobs never ran on that one. Guarded by `tests/background-ai-with-room.test.ts`.
