62. **A settings link lands on its category** (`settings-link-lands-on-its-category`). Settings are one page of
   Follow-up's own (the screen `follow-up-settings`, `client/settings-screens.ts`) with General, Connections, Agents,
   Pull requests, Dispatch and Display, in that order, on every Paseo version; Paseo's plugin page keeps one settings
   screen, `projects`, with the button there. Every link into settings passes its category to `openSettings`, which
   remembers it and opens the page on it; nothing writes the category and then opens settings. Where the window has room for two
   columns, a page's groups stand side by side (`Halves`, `client/settings-columns.tsx`), the same views as in one column, so
   resizing keeps what is open and typed. A link counts once: what
   was picked after it stays when Paseo's header switches the host and after a reload (`client/settings-visit.ts`). An
   address of one of the tabs Paseo drew until 2.12 still opens its page when the app is loaded at it (`oldAddress`).
   A page that moved into another one keeps opening: Following's id opens Agents (`categoryOf`), saved or linked. The
   whole page works with the keyboard alone: Tab goes through the pages, and a search match picked with Enter puts the
   cursor on its control. 2026-12-30, the developer: "if the paseo settings thing is too limiting, we can always just
   create our own page". Guarded by `tests/settings-screens.test.ts`,
   `tests/settings-columns.test.ts` and `scripts/shots/settings-tabs.mjs`.
