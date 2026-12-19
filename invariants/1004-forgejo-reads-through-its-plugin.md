1004. **Forgejo reads through its plugin, and cost nothing without it** (`forgejo-reads-through-its-plugin`). An
   `owner/name` PR that GitHub couldn't read (an error and no complete status) is read through the paseo-forgejo
   plugin's `forgejo.items.detail` (`server/forgejo.ts`), and its answer is an ordinary snapshot: state, head, conflict,
   reviews and the Forgejo Actions statuses as checks, never a new UI concept. The plugin is asked only when Paseo's
   plugin list shows it installed and on, and that list is read only when GitHub left a PR unread: without the plugin
   the observation is GitHub's, unchanged, and nothing else is called. A repository the plugin answered for skips GitHub
   until the plugin goes or the worker restarts, and GitHub off says nothing for it: a workspace whose PRs are all
   in such repositories shows no GitHub-off line, one with any GitHub PR still does. Read-only: nothing writes to Forgejo. Checks the plugin couldn't read
   leave the status incomplete, never "passed"; a failed read keeps the last known status. Issue #981 (2026-12-17):
   Forgejo PRs registered with register_pr showed "checks unknown" and "GitHub status unavailable" because only GitHub
   was asked. Guarded by `tests/forgejo.test.ts` ([docs/prs.md](docs/prs.md#reading-forgejo-pull-requests)).
