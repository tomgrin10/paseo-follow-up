1287. **An image sent to the line arrives as an image** (`an-image-sent-to-the-line-arrives-as-an-image`). An image the
   paired developer sends or forwards on Slack or Telegram goes to the agent as an image beside its message's words, a
   forwarded one under who sent it. All of them go, in as many messages as it takes. One that can't go is named in the
   thread with why, and the rest of the message still goes (invariant 1282). For a missing `files:read` scope the line says how to add it.
   Slack's token goes only over HTTPS to Slack's file host, on each redirect too; a picture on another site is never
   fetched. A download is streamed, capped at 5 MB and bounded in time, and it is an image only by its first bytes. The
   file is kept, 0600, only until the agent has it, and a worker's start never removes one a line still holds.
   An image answers no decision, and its file name is never the developer's words.
   2026-12-23: a screenshot sent to the Assistant was only named as missing. Root cause: the line had a way to fetch a
   voice clip and none for an image, though the agent's side already took pasted ones (invariant 97).
   `server/line-images.ts`. Guarded by `tests/line-images.test.ts`.
