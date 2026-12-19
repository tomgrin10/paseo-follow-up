import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { tempDir } from "./support/store-temp-dir";
import { LANDED_DEFAULTS, NOT_A_STOP, closeNotice, closedLines, closedNotices, emptyLandedBook, landedSettings, mergeLandedSettings, planCloses, prLanding, sourceKey, type LandedBook, type LandedSettings, type Releases, type ReleaseSource } from "../shared/landed-closes";
import { LandedCloses, releaseReader } from "../server/landed-closes";
import { reopenTask, updateObligation } from "../server/obligations";
import { askQuestion } from "../server/questions";
import { closedScopes } from "../server/scopes";
import { closedBlock, pickClosed, turnEndDecision } from "../shared/turn-checks.mjs";
import { closedHeader } from "../shared/agent-text.mjs";
import { featureById, featureOn } from "../shared/features.mjs";
import { parseAgentSettings } from "../shared/agent-settings";
import { RPC_TOOLS } from "../server/agent-parity";
import type { Obligation, State, Workspace } from "../shared/model";
import { pr, snapshot, workspace } from "./fixtures";

/**
 * Landed work closes itself (landed-work-closes-itself, 985.2 to 985.6). The shape is the 38-day replay's, every string
 * and number invented: a coordinator owns a task, a builder it started is linked to it and registered the PR; the PR
 * merged, and the task stayed "working" for a day or more because closing it was one more call nobody made.
 */
const t0 = Date.parse("2026-11-20T08:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
type Agents = NonNullable<Workspace["taskAgents"]>;
const merged = (n: number, at: number, repo = "acme/kiln") => pr({ key: `${repo}#${n}`, repo, number: n, snapshot: snapshot({ state: "MERGED", mergedAt: iso(at), mergeCommit: "c".repeat(40) }) });
const open = (n: number, repo = "acme/kiln") => pr({ key: `${repo}#${n}`, repo, number: n, snapshot: snapshot({ state: "OPEN" }) });
const task = (patch: Partial<Obligation> = {}): Obligation => ({ id: "task-ab12cd34", title: "Swap the kiln timer for the shared clock", status: "working", afterPrs: ["acme/kiln#41"], evidence: "", enable_follow_up: false, revision: 3, workingAgentId: "coord-3", linked: [{ agentId: "build-3", title: "Builder Fern", at: iso(t0 - 5 * HOUR) }], updatedAt: iso(t0 - 2 * HOUR), ...patch });
function shape(o: Partial<Obligation> = {}, agents: Partial<Agents> = {}, prs: Workspace["prs"] = [merged(41, t0)]): Workspace {
  const w = workspace({ id: "ws-wren", mainAgentId: "main-3", prs, obligations: [task(o)] });
  w.taskAgents = {
    "main-3": { title: "Main", state: "idle" },
    "coord-3": { title: "Coordinator Elm", state: "idle", parentAgentId: "main-3" },
    "build-3": { title: "Builder Fern", state: "idle", parentAgentId: "coord-3" },
    ...agents,
  } as Agents;
  return w;
}
const dry: LandedSettings = { ...LANDED_DEFAULTS, releaseSources: [] };
const live: LandedSettings = { ...dry, dryRun: false };
const plan = (w: Workspace, at: number, opts: { settings?: LandedSettings; book?: LandedBook; releases?: Releases; watches?: { agentId: string; prKey: string; until: string }[] } = {}) =>
  planCloses([w], opts.book ?? emptyLandedBook(), opts.settings ?? dry, opts.releases ?? {}, opts.watches ?? [], at);

test("landed-work-closes-itself: a task whose PRs all merged closes once the settle time passed (failing before: it stayed open)", () => {
  const w = shape();
  assert.equal(plan(w, t0 + 6 * HOUR - MIN, { settings: live }).closes.length, 0, "not before the 6 h settle");
  const p = plan(w, t0 + 6 * HOUR, { settings: live });
  assert.equal(p.closes.length, 1);
  assert.equal(p.closes[0]!.taskId, "task-ab12cd34");
  assert.equal(p.closes[0]!.landedAt, iso(t0));
  assert.match(p.closes[0]!.evidence, /PRs landed \(acme\/kiln#41 merged\)/);
});

test("landed-work-closes-itself: the settle counts from the last agent write after the merge, and is a setting", () => {
  const w = shape({ updatedAt: iso(t0 + 3 * HOUR) });
  assert.equal(plan(w, t0 + 8 * HOUR, { settings: live }).closes.length, 0, "an agent wrote to it 3 h after the merge");
  assert.equal(plan(w, t0 + 9 * HOUR, { settings: live }).closes.length, 1);
  assert.equal(plan(shape(), t0 + HOUR, { settings: { ...live, settleHours: 1 } }).closes.length, 1);
});

test("landed-work-closes-itself: no close while anything else moves it (the builder-liveness guard)", () => {
  const at = t0 + 7 * HOUR;
  const cases: [string, Workspace, string][] = [
    ["linked builder at work", shape({}, { "build-3": { title: "Builder Fern", state: "working", parentAgentId: "coord-3" } }), "moving: agent"],
    ["an agent below the builder at work", shape({}, { "probe-3": { title: "Probe", state: "working", parentAgentId: "build-3" } }), "moving: agent"],
    ["owner at work", shape({}, { "coord-3": { title: "Coordinator Elm", state: "working", parentAgentId: "main-3" } }), "moving: agent"],
    ["Session Guard holds the builder", shape({}, { "build-3": { title: "Builder Fern", state: "idle", parentAgentId: "coord-3", paused: true } }), "moving: pause"],
    ["an outside wait", shape({ waitsFor: { url: "https://github.com/acme/upstream/pull/7", at: iso(t0) } }), "moving: outside"],
    ["agent states unknown (What moves a task off)", Object.assign(shape(), { taskMovers: false as const }), "agent states unknown"],
  ];
  for (const [name, w, why] of cases) {
    const p = plan(w, at, { settings: live });
    assert.equal(p.closes.length, 0, name);
    assert.deepEqual(p.lines.map(l => l.event === "held" ? l.why : l.event), [why], name);
  }
  const q = shape();
  q.questions = [{ id: "Q4", title: "Which clock", question: "Shared or local?", options: [], recommend: null, big: null, background: null, links: [], prKey: null, taskId: "task-ab12cd34", taskRevision: null, askedBy: "main-3", askedAt: iso(t0 + HOUR), mode: "work-around", answer: null, closed: null, via: "ask" }] as never;
  assert.equal(plan(q, at, { settings: live }).closes.length, 0, "an open question on the task");
  const watched = plan(shape(), at, { settings: live, watches: [{ agentId: "build-3", prKey: "acme/kiln#44", until: iso(at + HOUR) }] });
  assert.equal(watched.closes.length, 0, "a live check watch by the builder");
});

test("landed-work-closes-itself: an open or unmerged PR, a developer-timed trigger, a Slack reply and a blocked task never close", () => {
  const at = t0 + 7 * HOUR;
  assert.equal(plan(shape({ afterPrs: ["acme/kiln#41", "acme/kiln#42"] }, {}, [merged(41, t0), open(42)]), at, { settings: live }).closes.length, 0);
  const closedPr = pr({ key: "acme/kiln#41", repo: "acme/kiln", number: 41, snapshot: snapshot({ state: "CLOSED" }) });
  assert.equal(plan(shape({}, {}, [closedPr]), at, { settings: live }).closes.length, 0);
  assert.equal(plan(shape({ trigger: { event: "deploy", delayDays: 1 } as never, enable_follow_up: true }), at, { settings: live }).closes.length, 0);
  assert.equal(plan(shape({ communication: { threadUrl: "https://acme.slack.com/archives/C1/p1", recipient: "Dana" } as never }), at, { settings: live }).closes.length, 0);
  assert.equal(plan(shape({ status: "blocked", ask: "Shared or local clock?" }), at, { settings: live }).closes.length, 0);
});

test("dry run (the default) closes nothing and logs every close it would make with what the shadow needs", () => {
  assert.equal(LANDED_DEFAULTS.dryRun, true);
  assert.equal(LANDED_DEFAULTS.settleHours, 6);
  const p = plan(shape(), t0 + 6 * HOUR);
  assert.equal(p.closes.length, 0);
  const line = p.lines[0]!;
  assert.equal(line.event, "would-close");
  assert.ok(line.event === "would-close");
  assert.deepEqual(line.owner, { id: "coord-3", title: "Coordinator Elm", state: "idle" });
  assert.deepEqual(line.linked, [{ id: "build-3", title: "Builder Fern", state: "idle" }]);
  assert.deepEqual(line.prs, [{ key: "acme/kiln#41", mergedAt: iso(t0), landedAt: iso(t0), how: "acme/kiln#41 merged" }]);
  assert.equal(line.landedAt, iso(t0));
  assert.equal(line.wouldCloseAt, iso(t0 + 6 * HOUR));
  assert.equal(line.notice, p.book.tasks["ws-wren:task-ab12cd34"] && closeNotice(task(), ["acme/kiln#41 merged"]));
  assert.equal(plan(shape(), t0 + 7 * HOUR, { book: p.book }).lines.length, 0, "logged once");
});

test("dry run: the shadow logs each sign of later work on a would-be-closed task once (agent harm)", () => {
  const first = plan(shape(), t0 + 6 * HOUR);
  const later = shape({ afterPrs: ["acme/kiln#41", "acme/kiln#47"], updatedAt: iso(t0 + 8 * HOUR) }, { "build-3": { title: "Builder Fern", state: "working", parentAgentId: "coord-3" } }, [merged(41, t0), open(47)]);
  const p = plan(later, t0 + 9 * HOUR, { book: first.book });
  const kinds = p.lines.filter(l => l.event === "after").map(l => l.event === "after" ? l.kind : "").sort();
  assert.deepEqual(kinds, ["pr", "turn", "update"]);
  const pr = p.lines.find(l => l.event === "after" && l.kind === "pr")!;
  assert.ok(pr.event === "after" && pr.hoursAfter === 3 && pr.owner === "coord-3" && pr.closedAt === iso(t0 + 6 * HOUR));
  assert.equal(plan(later, t0 + 10 * HOUR, { book: p.book }).lines.filter(l => l.event === "after").length, 0, "each kind once");
  const agentDone = plan(shape({ status: "done", evidence: "Shipped" }), t0 + 9 * HOUR, { book: first.book });
  assert.deepEqual(agentDone.lines.map(l => l.event === "after" ? l.kind : l.event), ["agent-closed"]);
});

test("985.2: a close notice reports the landing, names what reopens it, and never reads as stop", () => {
  const notice = closeNotice(task(), ["acme/kiln#41 merged"]);
  assert.equal(notice, `Follow-up closed task task-ab1 "Swap the kiln timer for the shared clock" because its PRs landed (acme/kiln#41 merged). A new PR or an open question on it reopens it by itself; reopen_task reopens it now.`.replace("task-ab1", "task-ab1"));
  assert.match(notice, /PRs landed/);
  assert.match(notice, /A new PR or an open question on it reopens it/);
  for (const text of [notice, closedHeader(1), closedHeader(3), closedBlock([notice])]) assert.doesNotMatch(text, NOT_A_STOP, text);
  assert.doesNotMatch(notice, /\b(stop|halt|pause)/i);
});

test("985.2: a task Follow-up closed reaches its owner and linked agents at their next turn end and status, without a message", async () => {
  const w = shape();
  const p = plan(w, t0 + 6 * HOUR, { settings: live });
  const c = p.closes[0]!;
  const o = w.obligations[0]!;
  Object.assign(o, { status: "done", evidence: c.evidence, finishedAt: iso(t0 + 6 * HOUR), closedBy: { at: iso(t0 + 6 * HOUR), landedAt: c.landedAt, notice: c.notice } });
  const notices = closedNotices(w, t0 + 7 * HOUR);
  assert.deepEqual(Object.keys(notices).sort(), ["build-3", "coord-3"]);
  assert.deepEqual(closedScopes({ workspaces: [w] } as State, t0 + 7 * HOUR)["coord-3"], [{ key: `task-ab12cd34@${iso(t0 + 6 * HOUR)}`, line: c.notice }]);
  assert.deepEqual(closedLines(w, t0 + 7 * HOUR), [c.notice], "workspace_status closedByFollowUp");
  // The owner's next turn end says it once, in any role; the one after says nothing.
  const d1 = turnEndDecision({ trigger: "hook", role: null, root: true, nudgeOn: false, changed: false, synced: true, needsYouCalled: false, askedElsewhere: false, now: t0 + 7 * HOUR, closed: notices["coord-3"], closedSaid: {} });
  assert.deepEqual(d1.closed?.lines, [c.notice]);
  assert.equal(d1.any, true);
  const d2 = turnEndDecision({ trigger: "hook", role: null, root: true, nudgeOn: false, changed: false, synced: true, needsYouCalled: false, askedElsewhere: false, now: t0 + 8 * HOUR, closed: notices["coord-3"], closedSaid: d1.closed!.receipt });
  assert.equal(d2.closed?.lines.length, 0);
  assert.equal(pickClosed(notices["build-3"], {}, t0).lines.length, 1, "the linked builder has its own receipt");
  // Without waking: the worker's only write is the store; it has no queue and sends nothing.
  assert.equal("attachQueue" in LandedCloses.prototype, false);
  assert.deepEqual(closedNotices(w, t0 + 31 * HOUR), {}, "offered for a day");
});

test("985.3: done on a task already done (by Follow-up or the agent) is a success that changes nothing", () => {
  const w = shape({ status: "done", evidence: "Closed by Follow-up: its PRs landed (acme/kiln#41 merged).", closedBy: { at: iso(t0 + 6 * HOUR), landedAt: iso(t0), notice: "n" }, finishedAt: iso(t0 + 6 * HOUR) });
  const before = JSON.stringify(w.obligations[0]);
  const o = updateObligation(w, { id: "task-ab12cd34", status: "done", caller: "coord-3", now: t0 + 7 * HOUR });
  assert.equal(o.status, "done");
  assert.equal(JSON.stringify(o), before, "nothing changed, not even the revision");
  assert.doesNotThrow(() => updateObligation(w, { id: "task-ab12cd34", status: "done", evidence: "Verified the clock in staging", caller: "coord-3", now: t0 + 7 * HOUR }));
  const own = shape({ status: "done", evidence: "Shipped", finishedAt: iso(t0) });
  assert.equal(updateObligation(own, { id: "task-ab12cd34", status: "done", caller: "coord-3" }).revision, 3);
  // Even a done task whose stored Slack reply would refuse a fresh done answers ok.
  const slack = shape({ status: "done", evidence: "Replied", communication: { threadUrl: "https://acme.slack.com/archives/C1/p1", recipient: "Dana" } as never });
  assert.doesNotThrow(() => updateObligation(slack, { id: "task-ab12cd34", status: "done", caller: "coord-3" }));
});

test("985.4: a new PR or an open question on a task Follow-up closed reopens it by itself", () => {
  const closedTask = { status: "done" as const, evidence: "Closed by Follow-up", closedBy: { at: iso(t0 + 6 * HOUR), landedAt: iso(t0), notice: "n" }, finishedAt: iso(t0 + 6 * HOUR) };
  const w = shape(closedTask, {}, [merged(41, t0), open(52)]);
  const o = updateObligation(w, { id: "task-ab12cd34", status: "done", afterPrs: ["acme/kiln#41", "acme/kiln#52"], caller: "build-3", now: t0 + 8 * HOUR });
  assert.equal(o.status, "waiting");
  assert.equal(o.closedBy, undefined);
  assert.equal(o.finishedAt, undefined);
  assert.equal(o.revision, 4);
  const q = shape(closedTask);
  askQuestion(q, "main-3", { title: "Clock source", question: "Shared or local?", task: "task-ab12cd34" } as never, "work-around", t0 + 8 * HOUR);
  assert.equal(q.obligations[0]!.status, "waiting");
  assert.equal(q.obligations[0]!.closedBy, undefined);
  // An agent's own done stays done when a question names it (only Follow-up's close reopens by itself).
  const own = shape({ status: "done", evidence: "Shipped", finishedAt: iso(t0) });
  askQuestion(own, "main-3", { title: "Clock source", question: "Shared or local?", task: "task-ab12cd34" } as never, "work-around", t0 + 8 * HOUR);
  assert.equal(own.obligations[0]!.status, "done");
});

test("985.5: Reopen is an agent tool, and reopening an open task is a no-op success", () => {
  const tool = RPC_TOOLS.find(t => t.name === "reopen_task");
  assert.ok(tool, "reopen_task is in RPC_TOOLS");
  assert.equal(tool!.rpc, "follow.reopen-task");
  assert.equal(tool!.kind, "write", "no confirm step: reopening loses nothing");
  const w = shape({ status: "done", evidence: "Closed by Follow-up", closedBy: { at: iso(t0), landedAt: iso(t0), notice: "n" }, finishedAt: iso(t0) });
  const r = reopenTask(w, { obligationId: "task-ab12" , now: t0 + HOUR });
  assert.equal(r.reopened, true);
  assert.equal(r.task.status, "waiting");
  assert.equal(r.task.closedBy, undefined);
  assert.equal(reopenTask(w, { obligationId: "task-ab12cd34" }).reopened, false);
});

test("985.6: a release-stage task closes on the published release, not on the merge", () => {
  const npm: ReleaseSource = { repo: "acme/kiln", kind: "npm", package: "kiln-timer" };
  const gh: ReleaseSource = { repo: "acme/kiln", kind: "github-release" };
  for (const src of [npm, gh]) {
    const settings = { ...live, releaseSources: [src] };
    const merged6 = plan(shape(), t0 + 7 * HOUR, { settings });
    assert.equal(merged6.closes.length, 0, `${src.kind}: merged, not released`);
    assert.deepEqual(merged6.sourcesToRead, [src], "the worker reads only the sources a merged PR waits on");
    const old = plan(shape(), t0 + 7 * HOUR, { settings, releases: { [sourceKey(src)]: { version: "2.3.0", publishedAt: iso(t0 - HOUR) } } });
    assert.equal(old.closes.length, 0, `${src.kind}: a release from before the merge doesn't carry it`);
    const rel = { [sourceKey(src)]: { version: "2.4.0", publishedAt: iso(t0 + 2 * HOUR) } };
    assert.equal(plan(shape(), t0 + 8 * HOUR - MIN, { settings, releases: rel }).closes.length, 0, "settle counts from the release");
    const p = plan(shape(), t0 + 8 * HOUR, { settings, releases: rel });
    assert.equal(p.closes.length, 1, src.kind);
    assert.equal(p.closes[0]!.landedAt, iso(t0 + 2 * HOUR));
    assert.match(p.closes[0]!.notice, /2\.4\.0/);
  }
  // Another repository's release source changes nothing for this one.
  assert.equal(plan(shape(), t0 + 7 * HOUR, { settings: { ...live, releaseSources: [{ repo: "acme/other", kind: "github-release" }] } }).closes.length, 1);
  // Cloud Run: the deploy check's anchor on this merge commit.
  const cr: ReleaseSource = { repo: "acme/kiln", kind: "cloud-run" };
  const p = merged(41, t0);
  assert.equal(prLanding(p, [cr], {}, t0 + HOUR).state, "release");
  p.deploymentAnchor = { mergeCommit: "c".repeat(40), at: iso(t0 + 3 * HOUR) };
  assert.deepEqual(prLanding(p, [cr], {}, t0 + 4 * HOUR), { state: "landed", at: iso(t0 + 3 * HOUR), how: "acme/kiln#41 merged, deployed" });
});

test("the release reader: npm by dist-tag then publish time, GitHub releases skipping drafts and prereleases", async () => {
  const calls: string[] = [];
  const fetcher = (async (url: string) => {
    calls.push(String(url));
    const body = String(url).includes("dist-tags") ? { latest: "2.4.0", beta: "2.5.0-beta.1" } : { time: { "2.4.0": iso(t0 + 2 * HOUR) } };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  }) as unknown as typeof fetch;
  const read = releaseReader({ fetch: fetcher, rest: async () => [{ tag_name: "v3.0.0-rc.1", published_at: iso(t0 + 3 * HOUR), prerelease: true }, { tag_name: "v2.9.0", published_at: null, draft: true }, { tag_name: "v2.8.0", published_at: iso(t0 + HOUR) }], registry: "http://registry.invalid" });
  assert.deepEqual(await read({ repo: "acme/kiln", kind: "npm", package: "kiln-timer" }), { version: "2.4.0", publishedAt: iso(t0 + 2 * HOUR) });
  await read({ repo: "acme/kiln", kind: "npm", package: "kiln-timer" });
  assert.equal(calls.filter(c => !c.includes("dist-tags")).length, 1, "the full document is read once per version");
  assert.deepEqual(await read({ repo: "acme/kiln", kind: "github-release" }), { version: "v2.8.0", publishedAt: iso(t0 + HOUR) });
  assert.deepEqual(await read({ repo: "acme/kiln", kind: "github-release", prerelease: true }), { version: "v3.0.0-rc.1", publishedAt: iso(t0 + 3 * HOUR) });
});

test("the worker: dry run writes the log and the book and closes nothing; live writes the closes; the switch off does nothing", async t => {
  const closed: string[] = [];
  const worker = async (settings: LandedSettings, on: boolean) => new LandedCloses(await tempDir(t, "landed-"), { snapshot: async () => ({ workspaces: [shape()] }) as unknown as State, enabled: async () => on, settings: async () => settings, watches: async () => [], readRelease: async () => null, close: async c => { closed.push(...c.map(x => x.taskId)); return [...c]; } });
  const w1 = await worker(dry, true);
  await w1.pass(t0 + 6 * HOUR);
  const log = (await readFile(w1.logPath, "utf8")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(log.map(l => l.event), ["would-close"]);
  for (const field of ["at", "workspaceId", "taskId", "title", "owner", "linked", "prs", "landedAt", "wouldCloseAt", "notice"]) assert.ok(field in log[0], field);
  assert.equal(closed.length, 0, "dry run closes nothing");
  assert.ok(JSON.parse(await readFile(w1.logPath.replace(/\.jsonl$/, ".json"), "utf8")).tasks["ws-wren:task-ab12cd34"]);
  const w2 = await worker(live, true);
  await w2.pass(t0 + 6 * HOUR);
  assert.deepEqual(closed, ["task-ab12cd34"]);
  const w3 = await worker(live, false);
  await w3.pass(t0 + 6 * HOUR);
  assert.equal(closed.length, 1, "off: nothing planned or closed");
});

test("the switch and the settings: on by default, dry run on, settle 6 h, release sources as data", () => {
  const f = featureById("landed-closes")!;
  assert.equal(f.field, "enable_landed_closes");
  assert.equal(featureOn("landed-closes", {}), true);
  assert.equal(featureOn("landed-closes", { enable_landed_closes: false }), false);
  const { file } = parseAgentSettings({ version: 1, roles: {}, enable_landed_closes: false, landed_closes: { dry_run: false, settle_hours: 2, release_sources: [{ repo: "acme/kiln", kind: "npm", package: "kiln-timer", tag: "beta" }] } });
  assert.equal(file.enable_landed_closes, false);
  assert.deepEqual(landedSettings(file.landed_closes), { dryRun: false, settleHours: 2, releaseSources: [{ repo: "acme/kiln", kind: "npm", package: "kiln-timer", tag: "beta" }] });
  assert.equal(parseAgentSettings({ version: 1, roles: {}, landed_closes: { release_sources: [{ repo: "acme/kiln", kind: "npm" }] } }).file.landed_closes, undefined, "an npm source names its package");
  assert.equal(mergeLandedSettings({ settle_hours: 2 }, { settle_hours: 6, dry_run: true }), undefined, "defaults leave the file");
});
