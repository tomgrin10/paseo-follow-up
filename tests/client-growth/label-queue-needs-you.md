raw: 350
gzip: 190

What the merge queue says to do about a PR it can't land, whole on the PR's row (client/prs.tsx, shared/merge-queue.ts,
shared/attention.ts), and two more labels in the queue's settings with their names, suggestions and clash check
(client/shipping.tsx). Measured on 2026-12-23 after merging main, against its base PR: +4,303 raw / +1,372 gzip over it;
these numbers plus the allowance cover that with a little room for the merge.
