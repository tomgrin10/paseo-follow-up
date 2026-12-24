1292. **A big list is kept too** (`a-big-list-is-kept-too`). A tracked list too long for localStorage
   (`LAST_KNOWN_MAX_CHARS`) is kept in IndexedDB on web and desktop (`client/kept-large.ts`), as the same text under the
   same key, so every check of a kept record (host, age, format, schema, list fingerprint, revision) reads it.
   localStorage holds a marker, and only a client that finds one holds its feed for the copy, at most `LARGE_WAIT_MS`
   of time the page is free (`freeWait`; a freeze as the app starts never uses up the wait, 2026-12-24);
   it then asks for what changed since that revision. Never written on a push: on screen at most every
   `LARGE_KEEP_MS`, when idle and only if something changed, and when the page hides or the client stops. A store that
   is missing, full, blocked or silent keeps nothing, and the client reads the whole list as before. 2026-12-23, the
   developer: "Scrolling and using workspaces gets slow and laggy when tons of follow-up stuff exists". Guarded by
   `tests/kept-large.test.ts`.
