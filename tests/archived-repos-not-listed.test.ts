import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./support/store-temp-dir";
import { glabApi, listMine, mineQueries } from "../server/gitlab";
import { searchVariables } from "../server/pr-inbox";
import { LISTED_FORGES } from "../shared/pr-inbox";
import { NOT_ARCHIVED } from "../shared/forge";

// archived-repos-not-listed (invariant 1058, issue #1019): a list of open PRs never shows one from an archived repository or
// project. It's read-only there, so nothing the developer or an agent could do would ever take it off the list.
// Invented data only; no GitLab is reached (a fake glab).
const ROOT = join(import.meta.dirname, "..");
const FAKE = join(ROOT, "tests/fixtures/fake-glab.mjs");
const NOW = Date.parse("2026-04-02T12:00:00Z");
const SINCE = NOW - 24 * 3600_000;
const HOST = "gitlab.acme.dev";
const ME = "lee.v";
const mr = (path: string, iid: number, o: Record<string, unknown> = {}) => ({
  iid, title: `Tweak ${iid}`, web_url: `https://${HOST}/${path}/-/merge_requests/${iid}`, state: "opened", draft: false,
  sha: `c0ffee${iid}`, source_branch: `b-${iid}`, target_branch: "main", author: { username: "omar-p", name: "Omar P" },
  updated_at: "2026-04-02T08:00:00Z", merged_at: null, reviewers: [], assignees: [{ username: ME }], labels: [],
  detailed_merge_status: "not_approved", has_conflicts: false, references: { full: `${path}!${iid}` }, description: "",
  ...o,
});
const project = (path: string, archived: boolean) => ({ id: path.length * 7, path_with_namespace: path, archived, permissions: { project_access: { access_level: 30 }, group_access: null } });

test("every forge's open-PR lists ask the forge to leave archived repositories out", () => {
  assert.deepEqual(Object.keys(NOT_ARCHIVED).sort(), [...LISTED_FORGES].sort(), "one rule per listed forge");
  const gh = searchVariables([{ filter: "label:ux" }], SINCE);
  for (const [name, q] of Object.entries(gh)) if (q.includes("is:open")) assert.ok(q.includes(NOT_ARCHIVED.github), `GitHub ${name}: ${q}`);
  const gl = mineQueries(ME, SINCE);
  for (const [name, q] of Object.entries(gl)) if (q.includes("state=opened")) assert.ok(q.includes(NOT_ARCHIVED.gitlab), `GitLab ${name}: ${q}`);
});

test("a GitLab merge request in an archived project is never listed open, even when GitLab's list returns it", async t => {
  const dir = await tempDir(t, "gl-archived-");
  const q = mineQueries(ME, SINCE);
  const at = (p: string) => `${HOST} ${p}`;
  // GitLab may ignore the list's filter (an older instance): the project read decides.
  const fixture = {
    [at("user")]: { username: ME, name: "Lee V" },
    [at(q.author)]: [], [at(q.reviewer)]: [], [at(q.approved)]: [],
    [at(q.assignee)]: [mr("tools/live", 11), mr("tools/frozen", 12), mr("tools/gone", 13)],
    [at(q.merged)]: [mr("tools/frozen", 9, { state: "merged", merged_at: "2026-04-02T07:00:00Z", author: { username: ME } })],
    [at("projects/tools%2Flive")]: project("tools/live", false),
    [at("projects/tools%2Ffrozen")]: project("tools/frozen", true),
    [at("projects/tools%2Fgone")]: { $status: 404, message: "404 Project Not Found" },
  };
  const file = join(dir, "glab.json"); writeFileSync(file, JSON.stringify(fixture));
  const log = join(dir, "glab.log"); appendFileSync(log, "");
  const env = { ...process.env, FOLLOW_UP_GLAB_BIN: FAKE, FAKE_GLAB_FIXTURE: file, FAKE_GLAB_LOG: log };
  const got = await listMine(glabApi(env), HOST, SINCE, NOW);
  const keys = got.prs.map(p => `${p.repo}#${p.number}`).sort();
  assert.ok(!keys.includes(`${HOST}/tools/frozen#12`), `the archived project's open MR is left out (${keys})`);
  assert.ok(keys.includes(`${HOST}/tools/live#11`));
  assert.ok(keys.includes(`${HOST}/tools/gone#13`), "a project read that fails is unknown, never archived: the row stays");
  assert.ok(keys.includes(`${HOST}/tools/frozen#9`), "a merged one is history, as on GitHub (its merged search has no archived filter)");
  assert.equal(readFileSync(log, "utf8").split("\n").filter(l => l.includes("projects/")).length, 3, "one project read per repository, never one per MR");
});
