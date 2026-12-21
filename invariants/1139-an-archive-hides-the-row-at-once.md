1139. **An archive hides the row at once** (`an-archive-hides-the-row-at-once`). A workspace the developer archives
   leaves every Follow-up list (Home, the sidebar view, Catch up, every count) in the frame of the click, whichever app
   it was archived from. Follow-up's own Archive (the row menu's confirm) puts `<workspaceId>/archive` in
   `client/pending-removals.ts` before Paseo's request. Paseo's own Archive hides the row from its client state on the
   click: the Paseo list (`watchHost`, `client/home-data.ts`) reads every change of that state, so a workspace that
   leaves it is hidden at once and one that comes back (Undo, a refused archive) shows again; an empty list is a
   reconnect, never an archive. Paseo's descriptor saying `archivingAt` hides it the same way for an archive started
   anywhere else (an agent, another client), and a later descriptor without it shows it again only when this list saw
   the archive start, so a descriptor sent before the developer's own Archive reached Paseo never brings the row back.
   Home's one model (invariant 141) reads its inputs through `withoutArchiving` (`shared/optimistic-removals.ts`); an
   archive entry never reads as a removed item inside the workspace (`withPendingRemovals` skips it). A refusal brings
   the row back with the existing failure toast; Paseo's Undo keeps the workspace. The entry settles once Paseo
   confirmed and both copies dropped the workspace (`settledArchives`), at most `CONFIRMED_KEEP_MS` after the confirm.
   2026-12-21, the developer: "When archiving a workspace, it takes a while to disappear from the workspace list, make
   it instant and optimistic": Follow-up's Archive waited for Paseo's whole archive and the worker's next push, and
   Follow-up read Paseo's client state only once, at open. Guarded by `tests/instant-archive.test.ts`, `INVARIANTS`
   (`an-archive-hides-the-row-at-once`) and `scripts/screenshots.mjs --only archive-instant` (click to gone, for both
   ways to archive; writes `archive-instant.json`).
