// A picture scene leaves the settings as it found them, also when it fails (scripts/keep-settings.mjs): scenes named
// together share one daemon, so what one leaves changed is what the next one draws.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { keepSettings } from "../scripts/keep-settings.mjs";

/** A host's settings, held in memory and answered as the worker does. */
function host() {
  const s = {
    features: { tasks: true, nudges: true, issues: false } as Record<string, boolean>,
    follow: { activeWindowDays: 3, maxAutoSends: 2, archive_review: null as unknown, workspaces: [{ id: "w1", title: "acme", enable_tracking: false, enable_auto_sends: false }, { id: "w2", title: "web", enable_tracking: true, enable_auto_sends: true }] },
    report: null as string | null, updates: { channel: "stable", enable_whats_new: true },
    actions: [{ id: "open", hidden: false }, { id: "do", hidden: true }],
    rules: { OLD: "p1" } as Record<string, string>, bases: {} as Record<string, string>,
    reviewers: { defaults: [] as unknown[], repos: { "example/api": [{ login: "dana-dev" }] } as Record<string, unknown[]> },
    workflows: { "example/app": null, "example/api": "graphite" } as Record<string, string | null>,
    compass: { sources: [{ id: "s-old1" }], glossary: [] as unknown[] },
    stats: {} as Record<string, unknown>, display: { sidebar_rows: "one" } as Record<string, unknown>,
  };
  let revision = 1;
  const map = (into: Record<string, string>, change: Record<string, string | null> = {}) => { for (const [k, v] of Object.entries(change)) if (v === null) delete into[k]; else into[k] = v; };
  const answers: Record<string, (i: any) => unknown> = {
    "follow.features": () => ({ features: Object.entries(s.features).map(([id, on]) => ({ id, on })) }),
    "follow.set-feature": i => { if (i.id === "nudges" && i.on && !s.features.tasks) throw new Error("Turn on Keep tasks moving first"); s.features[i.id] = i.on; },
    "follow.follow-settings": () => s.follow,
    "follow.set-follow-settings": ({ workspaces = [], ...rest }) => {
      Object.assign(s.follow, rest);
      for (const w of workspaces) Object.assign(s.follow.workspaces.find(x => x.id === w.workspaceId)!, { enable_tracking: w.follow, enable_auto_sends: w.enable_auto_sends });
    },
    "follow.report-destination": () => ({ workspaceId: s.report }), "follow.set-report-destination": i => { s.report = i.workspaceId; },
    "follow.updates": () => ({ ...s.updates, version: "9.0.0" }), "follow.set-updates": i => { Object.assign(s.updates, i); },
    "follow.dispatch-actions": () => ({ actions: s.actions }), "follow.set-dispatch-actions": ({ change }) => { s.actions.find(a => a.id === change.id)!.hidden = change.hidden; },
    "follow.dispatch-settings": () => ({ rules: Object.entries(s.rules).map(([team, projectId]) => ({ team, projectId })), bases: Object.entries(s.bases).map(([projectId, base]) => ({ projectId, base })) }),
    "follow.set-dispatch-settings": i => { map(s.rules, i.rules); map(s.bases, i.bases); },
    "follow.reviewer-settings": () => ({ config: s.reviewers }),
    "follow.save-reviewers": i => { if (i.repo === null) s.reviewers.defaults = i.reviewers; else if (i.reviewers.length) s.reviewers.repos[i.repo] = i.reviewers; else delete s.reviewers.repos[i.repo]; },
    "follow.pr-workflow": () => ({ repos: Object.entries(s.workflows).map(([repo, w]) => ({ repo, workflow: w ?? "auto", workflowFrom: w ? "repo" : "other" })) }),
    "follow.set-pr-workflow": i => { s.workflows[i.repo] = i.workflow; },
    "follow.compass": () => ({ settings: s.compass }),
    "follow.set-compass": i => {
      if (i.source) s.compass.sources.push({ id: "s-new1" });
      if (i.remove) s.compass.sources = s.compass.sources.filter(x => x.id !== i.remove);
      if (i.glossary) s.compass.glossary = i.glossary;
    },
    "follow.pr-stats-settings": () => ({ settings: { repos: s.stats } }),
    "follow.set-pr-stats": i => { if (i.delete) delete s.stats[i.repo]; else s.stats[i.repo] = { enable_stats: i.enable }; },
    "settings.display.read": () => ({ revision, values: s.display }),
    "settings.display.write": i => { if (i.revision !== revision) return { status: "conflict" }; revision++; s.display = i.values; return { status: "saved" }; },
  };
  const call = async (method: string, input: unknown = {}) => structuredClone(await answers[method](structuredClone(input)));
  return { s, call };
}
/** What the Settings scenes change between them. */
async function changeEverything(call: (m: string, i?: unknown) => Promise<unknown>) {
  await call("follow.set-feature", { id: "issues", on: true }); await call("follow.set-feature", { id: "nudges", on: false }); await call("follow.set-feature", { id: "tasks", on: false });
  await call("follow.set-follow-settings", { activeWindowDays: 9, maxAutoSends: 4, workspaces: [{ workspaceId: "w1", follow: true, enable_auto_sends: true }] });
  await call("follow.set-report-destination", { workspaceId: "w1" });
  await call("follow.set-updates", { channel: "beta", enable_whats_new: false });
  await call("follow.set-dispatch-actions", { change: { op: "hide", id: "open", hidden: true } });
  await call("follow.set-dispatch-settings", { rules: { ACME: "p2", OLD: "p2" }, bases: { p2: "develop" } });
  await call("follow.save-reviewers", { repo: null, reviewers: [{ login: "omar-example" }] }); await call("follow.save-reviewers", { repo: "example/web", reviewers: [{ login: "omar-example" }] });
  await call("follow.set-pr-workflow", { repo: "example/app", workflow: "graphite" });
  await call("follow.set-pr-stats", { repo: "example/app", enable: true });
  await call("follow.set-compass", { source: { label: "Dana" } }); await call("follow.set-compass", { glossary: [{ words: "the retry work", means: { issue: "APP-142" } }] });
  await call("settings.display.write", { revision: 1, values: { sidebar_rows: "four" } });
}

test("a scene that changes everything leaves every setting as it was", async () => {
  const h = host(), before = structuredClone(h.s);
  assert.equal(await keepSettings(h.call, async () => { await changeEverything(h.call as never); assert.notDeepEqual(h.s, before); return "drawn"; }), "drawn");
  assert.deepEqual(h.s, before);
});

test("so does one that fails, and its own error is the one shown", async () => {
  const h = host(), before = structuredClone(h.s);
  await assert.rejects(keepSettings(h.call, async () => { await changeEverything(h.call as never); throw new Error("the page never drew"); }), /the page never drew/);
  assert.deepEqual(h.s, before);
});

test("a setting that can't be put back fails the scene, and the others still are", async () => {
  const h = host();
  const call = async (m: string, i?: unknown) => { if (m === "follow.set-updates" && (i as { channel: string }).channel === "stable") throw new Error("updates are locked"); return h.call(m, i); };
  await assert.rejects(keepSettings(call, () => changeEverything(h.call as never)), /updates are locked/);
  assert.equal(h.s.report, null); assert.deepEqual(h.s.display, { sidebar_rows: "one" });
});

test("every Settings scene that writes a setting keeps the settings", () => {
  const files = readdirSync("scripts/shots").filter(f => /^settings-.*\.mjs$/.test(f));
  const loose = files.filter(f => { const text = readFileSync(`scripts/shots/${f}`, "utf8"); return /call\("follow\.(set|save)-|"set_\w+"|settings\.display\.write/.test(text) && !text.includes("keepSettings("); });
  assert.deepEqual(loose, []);
});
