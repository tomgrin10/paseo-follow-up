1289. **Setup's Close is one host's** (`setup-close-is-one-hosts`). Closing setup's popup puts away that host's setup, on
   every device, and says nothing about another host's. The host keeps Close (`view.closed`, invariant 244); a Close
   it hasn't answered yet holds in that host's copy for the session (`setupSession`, `client/setup-ui.ts`). Except
   for a setup reopened with Set up again: its Close is only in the query cache until the host accepts it
   (`client/onboarding.tsx`), so a Close that fails can show it again. Nothing about it goes in the device's storage,
   which every host the app shows shares. Found 2026-12-23 while fixing
   What's new with two hosts: one device mark, read by every host, put away a setup nobody had closed and told that
   host so. Guarded by `tests/setup-close-is-one-hosts.test.ts`.
