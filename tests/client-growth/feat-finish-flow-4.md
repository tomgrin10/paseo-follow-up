raw: 6000
gzip: 1800

The weekly archive review's card (client/archive-review.tsx: three groups, the confirm, a running and a failed run, what
stayed and why), its setting in Settings → Following, its three RPC contracts and their text: measured +9,330 raw /
+2,774 gzip over main on 2026-12-23, which is this file's numbers plus the allowance, with a little room.
The verdict rules, the digest and the schedule stay in the worker (shared/archive-verdicts.ts is not imported by the
client), and the confirm box is Archive N's own, now shared (client/archive-all.tsx).
