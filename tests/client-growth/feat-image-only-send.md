raw: 1800
gzip: 1100

An image with no words is enough to send, in every field that takes both: the shared send rule and the line that goes
with a lone image (shared/images.ts, client/image-attach.tsx), Home's Send to the Assistant button, and the pictures
drawn in a recorded answer (client/answer-images.tsx). CI measured +3,508 raw / +1,520 gzip over the base on 2026-12-22,
and giving the image to one question and Dispatch's own words for it added +942 / +307 (client/brief.tsx, client/new.tsx);
measured on 2026-12-23 after merging main: +4,686 / +1,878. These numbers plus the allowance cover that with a little room.
The fixes from the review on 2026-12-24 (an image for a second question refused on its field, a send that settles only
what it sent from the agent it sent it to, our line told by its images) made it +5,696 / +2,296 over main.
