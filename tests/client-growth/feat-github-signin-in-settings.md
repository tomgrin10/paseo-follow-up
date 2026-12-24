raw: 4_440
gzip: 1_790

GitHub's sign-in in Settings → Pull requests (client/github-signin.tsx): the row that offers it while no login works, the one-time code with Copy and GitHub's page, and one row for each way it ends, with its text table. There was no GitHub sign-in on any screen before. The code's Copy, the links and the buttons are the shared ones. Measured 2026-12-24 against #1225's 5945bf5f: +8,386 raw / +2,914 gzip. Past the shared allowance (4,096 / 1,280) that is 4,290 / 1,634, plus about 150 bytes of room on each. The client code is the same as at the last measure (+8,043 raw); part of the raw size is how short the minified names come out, which moves with the base.
