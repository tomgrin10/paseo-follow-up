# GitLab merge requests

Follow-up follows merge requests on gitlab.com and on your own GitLab the way it follows GitHub pull requests, through
the GitLab CLI (`glab`) on the machine Paseo runs on. A project whose remote is on GitLab gets its merge requests
tracked like any PR:

- Their pipeline, approvals, unresolved discussions, conflicts and GitLab's merge status show on Home, the panel and
  the merge request's sheet, which opens it on GitLab.
- Failed jobs, conflicts and open discussions go back to the agent that opened the merge request. A job allowed to
  fail counts as optional. Tasks due at merge come due as on GitHub.
- Merge, When ready (merge when the pipeline succeeds), Add reviewers (by GitLab username) and retargeting a stacked
  merge request after its parent merges all go through glab. When ready needs a pipeline running on the merge
  request's latest commit: without one GitLab would merge at once, so Follow-up says so instead.
- Rerun failed checks retries the merge request's latest pipeline, which runs its failed jobs again.
- The Pull requests page lists your merge requests beside your GitHub pull requests. Approve one, with a few seconds
  to Undo, or comment on its description and images and send it all as one review. Reviewing everything one after
  another is for GitHub only.
- Agents in a GitLab project are told glab's commands (`glab mr create`, `glab mr update`) instead of gh's,
  `tell_me_when` waits for the pipeline, and `register_pr` takes the merge request's URL.

Add reviewers offers your saved reviewers and the people last asked on that project, as on GitHub, but the picker
can't list a project's members yet (type the username). Not on GitLab yet: marking ready or draft, Graphite, merge queues, deploy checks and PR
statistics; each says so where its control would be. Send to Paseo shows workspaces on GitHub and Graphite pages only.

To set it up, install [glab](https://gitlab.com/gitlab-org/cli) (1.132 or later is recommended) and sign it in for
your GitLab host as the user Paseo runs as:

```sh
glab auth login --hostname gitlab.example.com
```

or give the Paseo daemon a token and the host in its environment:

```sh
export GITLAB_TOKEN=<a token with the api scope> GITLAB_HOST=gitlab.example.com
```

If your GitLab's web address has a port (`https://gitlab.example.com:8443`), set
`GITLAB_HOST=gitlab.example.com:8443`. An https remote keeps its port; an ssh remote's port is ssh's, so an ssh remote
of that host takes its web port from `GITLAB_HOST`. glab gets a host with a port through `GITLAB_HOST` too.

Follow-up treats gitlab.com, the host in `GITLAB_HOST` and any host glab is signed in to as GitLab. It asks glab about
a new host once, a little after start, and again about an hour later if glab didn't know it yet, so signing in later
needs no restart. Reads are paced per GitLab host and slow down when it rate-limits; your Refresh and actions never
wait, and a Refresh within 30 seconds of a read reuses it. GitHub repositories work as before, and no GitLab code
loads until a GitLab project or merge request shows up.
