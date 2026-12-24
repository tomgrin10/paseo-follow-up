raw: 4_440
gzip: 2_080

GitHub's sign-in in Settings → Pull requests (client/github-signin.tsx): the row that offers it while no login works, the one-time code with Copy and GitHub's page, and one row for each way it ends, with its text table. There was no GitHub sign-in on any screen before. The code's Copy, the links and the buttons are the shared ones. Measured twice on 2026-12-24 with the same client code: +8,386 raw / +2,914 gzip against #1225's 5945bf5f, and +8,412 raw / +3,181 gzip on main with every PR queued before it. Past the shared allowance (4,096 / 1,280) the larger one is 4,316 / 1,901, plus some room on each: the size moves with the base.
