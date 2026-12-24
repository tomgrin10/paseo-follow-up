raw: 4200
gzip: 1300

A merge queue driven by a label, on the Pull requests page: the queue's rules, read by both the client and the server
(shared/merge-queue.ts, shared/pr-inbox.ts), a row's queue word with its link, Remove from merge queue and Set merge
queue (client/prs.tsx), the label and check fields in Settings (client/shipping.tsx), and their text
(shared/text/prs.ts). Measured on 2026-12-23 after merging main: +8,141 raw / +2,526 gzip over it; these numbers plus
the allowance cover that with a little room for the merge.
