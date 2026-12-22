raw: 9900
gzip: 3500

Reply on every kind of Needs-you row and on every card: one shared form with its draft, images and dictation
(client/item-reply.tsx), the check that refuses a pasted key (shared/secret-shape.ts), the routes and marks the client
reads (shared/item-reply.ts), its text, and the line that draws it on each surface. The server's half is tree-shaken
out. CI measured +11,117 raw / +3,510 gzip over the base on 2026-12-22, and the stricter key check, with a
mark per item, added about +2,500 / +1,050; this file's numbers plus the allowance cover
that with a little room for the merge.
