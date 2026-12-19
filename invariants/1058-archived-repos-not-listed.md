1058. **No open PR from an archived repository is listed** (`archived-repos-not-listed`). An archived repository or
   project is read-only, so nothing the developer or an agent does could take its PR off a list. Every listed forge
   has one rule for leaving archived ones out (`NOT_ARCHIVED`, `shared/forge.ts`: GitHub's `archived:false`
   qualifier, GitLab's `non_archived=true` list parameter), and every open-PR list read builds from it: the Pull
   requests page's GitHub searches and custom sections (`searchVariables`, `server/pr-inbox.ts`) and its GitLab list
   reads (`mineQueries`, `server/gitlab.ts`). An instance that ignores GitLab's parameter is caught by the project
   read `listMine` already makes for Merge access (one a repository, kept an hour): an archived project's open merge
   requests are dropped. A project that can't be read is unknown, never taken for archived. Merged rows stay, as on
   GitHub: history, not something to act on. 2026-12-18, #1019: "Since archived project is readonly there is no way
   to modify such MRs to remove them from plugin scope. So the plugin should ignore them in the first place." Guarded
   by `tests/archived-repos-not-listed.test.ts` (a fake glab).
