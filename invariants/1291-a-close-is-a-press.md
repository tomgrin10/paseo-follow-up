1291. **A close is a press** (`a-close-is-a-press`). A phone sheet that opens by itself (setup, What's new) counts as
   closed by the developer only while it is open and after it was drawn. On the web Paseo keeps a closed phone sidebar
   mounted as an inactive panel, draws no sheet from it and answers `open` with a close at once (Paseo 0.20 and later).
   That is the host's refusal: nothing is written, and the surface gives the popup up (`useRefused`), so Home or the
   workspace panel draws it. With no other surface it asks again every `REFUSED_RETRY_MS`, so it shows once the
   sidebar opens. That retry is an empty sheet (`SheetProbe`), and the content mounts only once the host drew it: nobody
   is looking, so a retry reads nothing (invariant 18). Both sheets are `AutoSheet` (`client/layer.tsx`). 2026-12-23, found while rendering setup at
   390x844: the sidebar's row mounts first, so Set up again never appeared on a phone and setup went straight back to
   finished, and What's new was marked read without being seen. Guarded by `tests/a-close-is-a-press.test.ts`, whose
   stand-in follows the host's rule (`HostPanelActive`).
