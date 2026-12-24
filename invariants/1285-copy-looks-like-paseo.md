1285. **Copy on code looks like Paseo's** (`copy-looks-like-paseo`). Every code block and other monospace text in Follow-up
   is drawn in one box, `CopyBlock` (`client/copy-text.tsx`), with the copy control of Paseo's own code blocks:
   - **Paseo's icon in Paseo's place.** A small muted icon in the top right corner, 12 px from both edges: 14 px in a
     20 px button, 20 px in 44 px on a phone's layout (`useCompact`, the app's form factor, never a pane's width). It turns
     into a check when copied. No word, and no bar above the code.
   - **Shown on hover or focus**, and always on a phone's layout or where nothing can hover. Hidden, it still takes the
     keyboard's focus and keeps its name for a screen reader.
   - **Never over the code.** The text keeps 32 px free beside it; a phone has a band above the text instead.
   - **A path keeps its line**, and the line holds the same icon.
   A text to send (invariant 1213) is not code: its Copy text button stays.
   2026-12-22, the developer on a card's code block: "why is the copy button huge" and "Just make it look like how it
   looks in paseo's code blocks". Guarded by `tests/copy-looks-like-paseo.test.ts`, which fails when a file draws a Copy
   of its own on code; the `card-code-copy` scene shoots ours beside Paseo's.
