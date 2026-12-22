raw: 500
gzip: 650

An image with no words is enough to send, in every field that takes both: the shared send rule and the line that goes
with a lone image (shared/images.ts, client/image-attach.tsx), Home's Send to the Assistant button, and the pictures
drawn in a recorded answer (client/answer-images.tsx). CI measured +3,508 raw / +1,520 gzip over the base on 2026-12-22,
and giving the image to one question and Dispatch's own words for it added +942 / +307 (client/brief.tsx, client/new.tsx);
this file's numbers plus the allowance cover that with a little room for the merge.
