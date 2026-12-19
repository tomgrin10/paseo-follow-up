474. **The idle reading waits out a settle** (`idle-reading-waits-out-a-settle`). A HeapSettler settle drops RSS
   37-67 MB and RSS climbs back over ~150 s, so a window a settle cuts into or follows closely reads low and noisy
   (2026-12-15, 147 CI readings: settle inside the window median 221 SD 10.8; last settle 0-150 s before 236 SD 7.2;
   over 150 s before or none 240 SD 5-6.6). `scale-check`'s plain idle phase (no `--mix`, no `--burst`) restarts its
   window `SETTLE_CLEAR_MS` (150 s) after the last settle it sees (heartbeat settle times, or an RSS drop of
   `SETTLE_DROP_MB` under the recent max, `settleDrops`), at most `IDLE_EXTRA_WINDOWS` (2) times
   (`phasedWindowStart`), judges only the window's samples, and `scale-diag` says whether the window was clean
   (`idleInPhase`, `idleWindows`, `idleWaitS`). `scale-readings` derives the budget from in-phase readings only
   (`scaleDiagReadings` `inPhase`; readings without the field count), idle drift too; the peak's drift reads every reading. Out-of-
   phase noise had forced the sensitivity pins down to 70 % and ±7 MB (#800); in-phase readings restore 75 % at +20,
   85 % / 90 % per image at +25 / +30 and ±6 MB drift steps. Guarded by `tests/scale-budget.test.ts`.
   **The idle reading follows a settle** (`idle-reads-after-a-settle`): the worker settles on its first quiet minute
   8 MB over its floor (start-up counts as busy, `HeapSettler`), and the plain idle window is held until heartbeat.json
   reports a settle, or that none is owed (RSS under the floor plus `IDLE_SETTLE_OWED_MB`), for at most
   `IDLE_SETTLE_WAIT_MS` (`idleSettleState`); a reading still owed one is out of phase (`idleSettle` on the scale-diag
   line). 2026-12-18: #1027 failed its same-runner idle check (+7 against 5.6) with all eight readings showing no settle
   at all: the worker never reached its 48 MB growth trigger, so each idle median sat wherever V8's own collections left
   RSS, and the base alone read 213-230 MB on one runner. Guarded by `tests/scale-budget.test.ts` (a quiet worker
   regrowing short of the trigger settles once; the window waits for it) and `tests/memory-settle.test.ts`.
