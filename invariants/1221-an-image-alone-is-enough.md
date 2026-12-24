1221. **An image alone is enough** (`an-image-alone-is-enough`). Anywhere Follow-up takes the developer's words and an
   image (a question's Something else, a pick's note, Reply instead, the Reply on any item or card,
   Add note, the brief card's answer and Reply, the Assistant's and an agent's box, More context, Your questions, Catch up, Home's search, New), an image with no words
   sends. One rule decides it (`sendable`, `client/image-attach.tsx`): words or an image, no image still being read, a
   recipient that takes them. The words are then a plain line naming the images (`imageLine`, `shared/images.ts`:
   "The answer is the attached image."), filled by the client and again by the worker (agent tools), so no recorded
   answer, chat row or channel holds empty text. On a card with several questions an image answers one at most, the one
   whose field it is drawn in (`picturedIn`: where it was added, or the last open field once that one closes): the
   others still need their own words, and it rides that answer's message, never another's. New work that is only an
   image is called "From an image" and the time, never our line. The answer field stops saying "required" once an image is there. A
   failed send keeps the image, says so and leaves the field empty: our line is never typed for the developer. An image
   still being read when its field is cleared (Cancel) is dropped and never lands in the next answer. Put in
   chat and Copy carry words only, so an image alone is nothing to them. The answered question or card shows the
   picture: a second copy under `plugin-data/follow-up/answer-images/` (0600, the newest 200 and 100 MB in all), read
   by id through `follow.answer-image`, never by a path.
   Like any answer it says who gave it (`by`: the developer, or the agent that answered for them, invariant 1272). A
   pick's note that was only an image is not passed to the workspace that pick starts, which doesn't get the image.
   Our line is told from the developer's words by the images recorded beside it (`ourLine`), never by its text: typed
   with no image it is theirs, kept by a failed send and by Try again (`imagesOnly` on the dispatch record). A stopped
   message counts as sent again only with the same words and the same pictures. An image for a second question on a card
   is refused on that field, with why. A field clears only the images it sent (`sentImages`), from the agent it sent
   them to. An outside ask's answer keeps its picture too, Send again on it takes the picture along, and our line never
   goes without one. An answer that is refused never costs another its own.
   2026-12-22, the developer, on a question's Something else holding an image under "Your answer (required)" that
   couldn't be sent: "make it so I can send a message only with image". Guarded by
   `tests/image-alone-is-enough.test.ts` and `tests/send-again-keeps-the-picture.test.ts`.
