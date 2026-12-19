1071. **An ask's links and pictures reach its card** (`ask-links-reach-the-card`). Every link and picture an agent
   attaches to an ask shows on the card the developer answers, on every surface and at phone width:
   - **A decision `needs_you` writes carries the call's links** onto each question it makes (`questionLinksOf`): a
     url or path as it is, the first tracked PR as the question's own PR, any other PR as its page's link. A decision
     restated as an open question adds the links that question lacks.
   - **Nothing is dropped silently.** url or path links beside `questions` alone are refused with the fix
     (`QUESTIONS_LINKS_ERROR`); a call folded into cards the server found says its links aren't shown
     (`FOLDED_LINKS_NOTE`).
   - **A picture shows as a picture.** A path link to an image inside the asking agent's workspace (from `ask_question`
     or `needs_you`) becomes a one-picture card (`server/ask-pictures.ts`), and a one-picture card linked from a
     question draws the picture at the column's width, at most 240 px tall (`isPictureCard`, `pictureBox`,
     `CardLinkRow`). A picture outside the workspace stays a path, and the tool's reply says why.
   2026-12-18, the developer could not see the picture a decision was about: the card on the phone showed only the
   four options, "no picture and no link". Guarded by `tests/ask-links-reach-the-card.test.ts`.
