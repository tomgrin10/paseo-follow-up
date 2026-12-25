// A picture scene changes settings to show them, and scenes named together share one daemon: whatever a scene leaves
// changed is what the next one draws. `keepSettings(call, run)` reads the settings, runs the scene and puts back what
// differs, also when the scene fails. It lives outside scripts/shots, where every file is loaded as a scene.

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const lower = s => s.toLowerCase();

/** What each part reads, and how it writes back the differences between `was` (before the scene) and `now`. */
const PARTS = [
  // Sources before the features: reading them may be what goes off again.
  { read: async call => { const { sources, glossary } = (await call("follow.compass", {})).settings; return { sources: sources.map(x => x.id), glossary }; },
    write: async (call, was, now) => {
      for (const remove of now.sources.filter(id => !was.sources.includes(id))) await call("follow.set-compass", { remove });
      if (!same(was.glossary, now.glossary)) await call("follow.set-compass", { glossary: was.glossary });
    } },
  // Features: a part can only be turned on while what it belongs to is on. On in the listed order, then off from the end.
  { read: async call => (await call("follow.features", {})).features.map(f => ({ id: f.id, on: f.on })),
    write: async (call, was, now) => {
      const changed = was.filter(f => now.find(n => n.id === f.id)?.on !== f.on);
      for (const f of [...changed.filter(f => f.on), ...changed.filter(f => !f.on).reverse()]) await call("follow.set-feature", f);
    } },
  { read: async call => {
      const { activeWindowDays, maxAutoSends, archive_review, workspaces } = await call("follow.follow-settings", {});
      return { rest: { activeWindowDays, maxAutoSends, archive_review: archive_review ?? null }, workspaces: workspaces.map(w => ({ workspaceId: w.id, follow: w.enable_tracking, enable_auto_sends: w.enable_auto_sends })) };
    },
    write: async (call, was, now) => {
      const workspaces = was.workspaces.filter(w => { const n = now.workspaces.find(x => x.workspaceId === w.workspaceId); return n && !same(n, w); });
      await call("follow.set-follow-settings", { ...was.rest, ...workspaces.length ? { workspaces } : {} });
    } },
  // After the workspaces: reports can only go to a followed one.
  { read: async call => (await call("follow.report-destination", {})).workspaceId,
    write: (call, workspaceId) => call("follow.set-report-destination", { workspaceId }) },
  { read: async call => { const { channel, enable_whats_new } = await call("follow.updates", {}); return { channel, enable_whats_new }; },
    write: (call, was) => call("follow.set-updates", was) },
  { read: async call => (await call("follow.dispatch-actions", {})).actions.map(a => ({ id: a.id, hidden: !!a.hidden })),
    write: async (call, was, now) => {
      for (const a of was) if (now.find(n => n.id === a.id)?.hidden !== a.hidden) await call("follow.set-dispatch-actions", { change: { op: "hide", ...a } });
    } },
  { read: async call => {
      const { rules, bases } = await call("follow.dispatch-settings", {});
      return { rules: Object.fromEntries(rules.map(r => [r.team, r.projectId])), bases: Object.fromEntries(bases.map(b => [b.projectId, b.base])) };
    },
    write: (call, was, now) => call("follow.set-dispatch-settings", Object.fromEntries(["rules", "bases"].map(k => [k, { ...Object.fromEntries(Object.keys(now[k]).map(id => [id, null])), ...was[k] }]))) },
  { read: async call => (await call("follow.reviewer-settings", {})).config,
    write: async (call, was, now) => {
      if (!same(was.defaults, now.defaults)) await call("follow.save-reviewers", { repo: null, reviewers: was.defaults });
      for (const repo of new Set([...Object.keys(was.repos), ...Object.keys(now.repos)])) if (!same(was.repos[repo], now.repos[repo])) await call("follow.save-reviewers", { repo, reviewers: was.repos[repo] ?? [] });
    } },
  // A repository's own workflow; null puts it back on the rule. One the scene made for it stays, used by nobody.
  { read: async call => Object.fromEntries((await call("follow.pr-workflow", {})).repos.map(r => [r.repo, r.workflowFrom === "repo" ? r.workflow : null])),
    write: async (call, was, now) => {
      for (const [repo, workflow] of Object.entries(now)) if ((was[repo] ?? null) !== workflow) await call("follow.set-pr-workflow", { repo, workflow: was[repo] ?? null });
    } },
  // Statistics the scene turned on go, data and all; a repository that had them keeps what it had.
  { read: async call => Object.fromEntries(Object.entries((await call("follow.pr-stats-settings", {})).settings.repos).map(([repo, s]) => [lower(repo), s])),
    write: async (call, was, now) => {
      for (const repo of Object.keys(now)) if (!was[repo]) await call("follow.set-pr-stats", { repo, enable: false, delete: true });
    } },
  // Last: some of the writes above can move a Display value too.
  { read: async call => (await call("settings.display.read")).values,
    write: async (call, values) => {
      for (let i = 0; i < 5; i++) {
        const { revision } = await call("settings.display.read");
        if ((await call("settings.display.write", { revision, values }))?.status !== "conflict") return;
      }
      throw new Error("Display settings kept changing");
    } },
];

/**
 * Runs a scene and leaves the settings as they were. A part that can't be read is left alone. A part that can't be put
 * back fails the scene, unless the scene itself failed: then that error is the one to see.
 * @template T
 * @param {(method: string, input?: object) => Promise<any>} call
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function keepSettings(call, run) {
  const kept = [];
  for (const part of PARTS) kept.push(await part.read(call).then(was => ({ part, was }), () => null));
  const errors = [];
  let result;
  try { result = await run(); } catch (e) { errors.push(e); }
  for (const k of kept) if (k) {
    try { const now = await k.part.read(call); if (!same(now, k.was)) await k.part.write(call, k.was, now); }
    catch (e) { errors.push(e); }
  }
  if (errors.length) throw errors[0];
  return result;
}
