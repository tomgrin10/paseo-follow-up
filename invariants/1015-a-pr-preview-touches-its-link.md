1015. **A PR preview touches its link** (`a-pr-preview-touches-its-link`). Every PR link's hover preview (invariant 461)
   opens against the link it came from: its box touches or overlaps the link's box, within `TOUCH_PX` (3 px), on every
   window size, so the pointer moves from the link straight into it and never crosses a gap where the preview could
   close. `previewPlace` (`shared/pr-link.ts`) puts it under the link with its top on the link's bottom, or above it with
   its bottom on the link's top when the room below is short and there is more above; its left edge is the link's,
   moved left only to stay inside the window, and it may cover the card's text, never the link. The hover-intent delay
   stays, and the phone's long-press sheet is unchanged. 2026-12-17, the developer: "The PR preview on hover opens up far from the link itself,
   it makes it impossible to reach it with the mouse, make it be next to the link, don't be afraid to block the card
   text, it's fine"; the loading indicator he asked for at the link was dropped the same day (the preview
   already draws its loading skeleton). Guarded by `tests/pr-link.test.ts` (`previewTouches` over a grid of links and window sizes), `tests/pr-link-sites.test.ts` and `scripts/screenshots.mjs --only pr-anchor` (`pr-anchor.json`: each
   shot's link and preview boxes and whether they touch).
