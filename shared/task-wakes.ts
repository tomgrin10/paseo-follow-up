import { z } from "zod";
import type { ListObligation, ListWorkspace } from "./list";
import type { Obligation, Workspace } from "./model";
import { lazySchema } from "./lazy-schema";
import { agentJobSchema, quietAgentSchema } from "./quiet-agents";
import { movable, taskBacking, MOVER_DEPTH, type MoverAgent } from "./task-movers";
import { checksState, type ChecksState } from "./pr-status";
import { reviewAsks, someoneElses } from "./pr-ownership";
import { forgeMerges, mergeBlockers } from "./pr-actions";
import { whoMerges } from "./pr-workflow";
import { findPr } from "./forge";
import { queuedToMerge } from "./coordination";

/**
 * A stopped task wakes its owner (docs/coordination.md "When nothing moves a task"; invariants
 * a-stopped-task-wakes-its-owner, a-wake-never-reaches-an-archived-or-held-agent, wakes-are-capped-per-agent).
 *
 * What moves a task (shared/task-movers.ts) says when nothing does. Before this, nobody heard it: a recheck or a
 * trigger never woke an idle agent, and the hand-off line went to the main agent at its own turn end. Now, once a
 * task's backing has been dead for `stopMinutes`, Follow-up sends one message to its lowest owner: the agent that
 * started the idle leaf (usually the coordinator), or the leaf itself when it owns the task. When nothing moves
 * `escalateMinutes` after that, the next agent up hears it, up to the main agent; then no more for that stop.
 *
 * Resource-safe: an archived agent never gets one (the wake goes one level up); an agent inside a Session Guard hold
 * gets none until the hold ends (the hold's own hand-back continues it); each agent gets at most `perHour` wakes an
 * hour, and the tasks over the cap fold into its next wake's list, never dropped. When a workspace has open tasks and
 * nothing moves any of them, its main agent gets one list of those it hasn't heard of in their current stop, at most
 * once per `nothingMovesHours`.
 *
 * A task that waits isn't stopped (`waitsNow`): its open PRs need nothing from their author, or its agent chose a date
 * to look again. 2026-12-22: nearly all of the first planned wakes were false, a third of those for such tasks and
 * over half the same list again.
 */

export type WakeSettings = { dryRun: boolean; stopMinutes: number; escalateMinutes: number; perHour: number; nothingMovesHours: number };
/** dryRun ships on: the 24 h shadow logs every wake it would send before any goes out. */
export const WAKE_DEFAULTS: Readonly<WakeSettings> = Object.freeze({ dryRun: true, stopMinutes: 15, escalateMinutes: 30, perHour: 3, nothingMovesHours: 2 });
/** agents.json `task_wakes` (set_agent_setting `task_wakes`): only what differs from the defaults is kept. */
export const wakeSettingsSchema = lazySchema(() => z.strictObject({
  dry_run: z.boolean().optional(),
  stop_minutes: z.number().int().min(5).max(1440).optional(),
  escalate_minutes: z.number().int().min(10).max(1440).optional(),
  per_hour: z.number().int().min(1).max(20).optional(),
  nothing_moves_hours: z.number().min(0.5).max(48).optional(),
}));
export type WakeSettingsFile = z.infer<typeof wakeSettingsSchema>;
export function wakeSettings(file: WakeSettingsFile | undefined | null): WakeSettings {
  const d = WAKE_DEFAULTS;
  return { dryRun: file?.dry_run ?? d.dryRun, stopMinutes: file?.stop_minutes ?? d.stopMinutes, escalateMinutes: file?.escalate_minutes ?? d.escalateMinutes, perHour: file?.per_hour ?? d.perHour, nothingMovesHours: file?.nothing_moves_hours ?? d.nothingMovesHours };
}
/** A change merged onto the saved one; a field set to its default leaves the file. */
export function mergeWakeSettings(saved: WakeSettingsFile | undefined, change: WakeSettingsFile): WakeSettingsFile | undefined {
  const next: Record<string, unknown> = { ...saved, ...change };
  const defaults: Record<string, unknown> = { dry_run: WAKE_DEFAULTS.dryRun, stop_minutes: WAKE_DEFAULTS.stopMinutes, escalate_minutes: WAKE_DEFAULTS.escalateMinutes, per_hour: WAKE_DEFAULTS.perHour, nothing_moves_hours: WAKE_DEFAULTS.nothingMovesHours };
  for (const [k, v] of Object.entries(next)) if (v === undefined || v === defaults[k]) delete next[k];
  return Object.keys(next).length ? next as WakeSettingsFile : undefined;
}

/** One task's wake record: when nothing first moved it (Follow-up's own clock), how far up it went, and the last wake. */
const taskWakeSchema = lazySchema(() => z.object({
  stoppedAt: z.string(),
  /** Ladder steps used: the next wake goes to step `level`. */
  level: z.number().int().min(0).max(64),
  lastAt: z.string().optional(),
  lastTo: z.string().optional(),
  /** Backing came back at this time; the record goes once it has held `escalateMinutes`. */
  movedAt: z.string().optional(),
  /** The main agent got this task in its nothing-moves list during this stop: its own ladder step is done. */
  toldMain: z.string().optional(),
  /** It waits (`waitsNow`) since then: no wake, and after `escalateMinutes` of it the ladder starts over. */
  waitsSince: z.string().optional(),
  /** The wait ended then: the wake's own clock, while `stoppedAt` stays the moment nothing moved the task. */
  wakeFrom: z.string().optional(),
  /** Why the due wake waits, last logged (each reason is logged once). */
  held: z.string().optional(),
  /**
   * a-recheck-holds-a-nudge-once: the first future re-check date a waiting task carried during this stop. It holds the
   * nothing-moving line (shared/task-nudges.ts) until then, once: a later re-check write never moves it.
   */
  recheckHold: z.string().optional(),
}));
export type TaskWake = z.infer<typeof taskWakeSchema>;
export const wakeBookSchema = lazySchema(() => z.object({
  version: z.literal(1),
  /** The mode the records were made in: switching dry run off starts a fresh book, so live wakes start from zero. */
  mode: z.enum(["dry-run", "live"]),
  /** By `<workspaceId>:<taskId>`. */
  tasks: z.record(z.string(), taskWakeSchema),
  /** Wake times per agent, the last hour only (the cap): at most per_hour each, pruned every pass. */
  sent: z.record(z.string(), z.array(z.string())),
  /** The last "nothing moves" list per workspace. */
  main: z.record(z.string(), z.string()),
  /** Agents another agent started (shared/quiet-agents.ts): seen at work, or since when they are quiet. By agent id. */
  agents: z.record(z.string(), quietAgentSchema).default({}),
  /** Agents idle on background jobs, and since when those are gone. By agent id. */
  jobs: z.record(z.string(), agentJobSchema).default({}),
}));
export type WakeBook = z.infer<typeof wakeBookSchema>;
export const emptyWakeBook = (dryRun = WAKE_DEFAULTS.dryRun): WakeBook => ({ version: 1, mode: dryRun ? "dry-run" : "live", tasks: {}, sent: {}, main: {}, agents: {}, jobs: {} });

export type WakeTask = { workspaceId: string; taskId: string; title: string; agentId: string | null; agentTitle: string | null; agentState: MoverAgent["state"] | null; jobEnded: boolean; stoppedAt: string; level: number; from: string | null; status: Obligation["status"]; prs: WakePr[] };
/** A task's open PR as the wake saw it, for reading the log later. */
export type WakePr = { key: string; draft: boolean; checks: ChecksState | "unread"; conflict: boolean; asks: boolean; /** Its agent merges it itself, and could now. */ merge: boolean };
export type Wake = { workspaceId: string; to: string; toTitle: string | null; kind: "owner" | "nothing-moves"; tasks: WakeTask[]; text: string; messageId: string; at: string };
export type WakeHold = { workspaceId: string; taskId: string; to: string | null; why: "archived" | "held" | "capped" | "unknown" | "top" | "pr" | "date" };
export type WakePlan = { book: WakeBook; wakes: Wake[]; holds: WakeHold[] };

const HOUR = 3_600_000;
const id8 = (id: string) => id.slice(0, 8);
const name = (a: MoverAgent | undefined, fallback = "Agent") => a?.title?.trim() || fallback;
export const wakeKey = (workspaceId: string, taskId: string) => `${workspaceId}:${taskId}`;

/**
 * Who hears a stopped task, lowest first: the leaf's chain up Paseo's parentAgentId, starting at the leaf only when it
 * owns the task (it is the task's agent, or nobody above it is known), else at the agent that started it; the main
 * agent last. `leaf` is taskBacking's `stopped.agentId`.
 */
export function wakeLadder(o: Pick<Obligation, "workingAgentId">, leaf: string | null, agents: Readonly<Record<string, MoverAgent>>, mainAgentId: string | null | undefined): string[] {
  const up: string[] = [];
  const seen = new Set<string>();
  for (let id: string | null = leaf ?? o.workingAgentId ?? null; id && !seen.has(id) && up.length <= MOVER_DEPTH * 2; id = agents[id]?.parentAgentId ?? null) { seen.add(id); up.push(id); }
  const ladder = up.length > 1 && up[0] !== o.workingAgentId ? up.slice(1) : up;
  if (mainAgentId && !ladder.includes(mainAgentId)) ladder.push(mainAgentId);
  return ladder;
}

/** The agents above `ids` (by parent, a few levels) and the main agent: what the worker reads for the ladders. */
export function wakeLadderIds(ids: readonly string[], mainAgentId: string | null | undefined, parentOf: (id: string) => string | null): string[] {
  const out = new Set<string>(mainAgentId ? [mainAgentId] : []);
  const known = new Set(ids);
  for (const id of ids) {
    let p = parentOf(id);
    for (let depth = 0; p && depth < MOVER_DEPTH && !known.has(p); depth++) { if (out.has(p)) break; out.add(p); p = parentOf(p); }
  }
  return [...out].filter(id => !known.has(id));
}

const minutes = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
};
const stateWord = (t: WakeTask) => t.agentState === "closed" ? "is closed" : t.agentState === "archived" ? "is archived" : t.jobEnded ? "is idle and its job ended" : "is idle";
const taskLine = (t: WakeTask, now: number) => `${id8(t.taskId)} "${t.title}": nothing has moved it for ${minutes(now - Date.parse(t.stoppedAt))}${t.agentId ? `; ${t.agentTitle ?? "its agent"} ${stateWord(t)}` : ""}${t.from ? `; ${t.from} had it first and nothing moved since` : ""}.`;
const ASK = "Pick it back up: continue it yourself or with the agent that had it, hand it on, record what it waits for (update_obligation with waitsFor or a trigger), or mark it done if it is finished.";
const ASK_MANY = "For each one: continue it yourself or with the agent that had it, hand it on, record what it waits for (update_obligation with waitsFor or a trigger), or mark it done if it is finished.";

/** The wake's words. They never tell an agent to halt: they name the task and ask it to move it again. */
export function wakeText(kind: Wake["kind"], tasks: readonly WakeTask[], now: number, open = tasks.length): string {
  const before = open - tasks.length;
  if (kind === "nothing-moves") return [`Follow-up: nothing is moving any of this workspace's ${open} open task${open === 1 ? "" : "s"}: no agent at work on them, no checks running, no question or check-back pending.`, ...tasks.map(t => `- ${taskLine(t, now)}`), ...(before > 0 ? [`You heard about the other ${before} before.`] : []), ASK_MANY].join("\n");
  if (tasks.length === 1) return `Follow-up: task ${taskLine(tasks[0]!, now)} ${ASK}`;
  return [`Follow-up: ${tasks.length} tasks you're the nearest owner of have nothing moving them:`, ...tasks.map(t => `- ${taskLine(t, now)}`), ASK_MANY].join("\n");
}

type Pr = Workspace["prs"][number];
const prSettled = (p: Pr) => p.snapshot?.state === "MERGED" || p.snapshot?.state === "CLOSED" ? p.snapshot.state : p.recordedState === "MERGED" || p.recordedState === "CLOSED" ? p.recordedState : null;
/**
 * A PR its agent merges itself (`whoMerges`: a No review repository, or register_pr's agentMerges) that could merge now:
 * nobody else will. Under an open parent only when that could too. The developer's and the maintainers' merges are theirs.
 */
function agentCanMerge(p: Pr, prs: readonly Pr[], depth = 0): boolean {
  const s = p.snapshot;
  if (!s?.complete || s.state !== "OPEN" || s.draft || whoMerges(p) !== "agent" || queuedToMerge(p)) return false;
  if (forgeMerges(s) ? mergeBlockers(p).length : s.conflict || s.baseMerged || checksState(s) !== "passed" || ["REVIEW_REQUIRED", "CHANGES_REQUESTED"].includes(s.reviewDecision ?? "")) return false;
  const parent = p.parent ? findPr(prs, p.parent) : null;
  return !parent || !!prSettled(parent) || depth < 100 && agentCanMerge(parent, prs, depth + 1);
}
const prFacts = (p: Pr, prs: readonly Pr[]): WakePr => {
  const s = p.snapshot;
  return { key: p.key, draft: !!s?.draft, checks: s?.complete ? checksState(s) : "unread", conflict: !!s?.conflict, asks: !!s && reviewAsks(s), merge: agentCanMerge(p, prs) };
};
/**
 * What a task nothing moves waits for, or null when it only stopped:
 * - "date": a waiting task whose agent chose the date to look again, still ahead (the default one, RECHECK_DAYS after
 *   any update, is on nearly every task and says nothing);
 * - "pr": at least one open PR, and none that needs its author: no failed or cancelled checks, no conflict, no review
 *   that asks for a fix, no draft under a task its agent still calls "working", and none its agent could merge itself now.
 *   An unread PR counts as waiting.
 */
export function waitsNow(o: Obligation, w: Pick<Workspace, "prs">, now: number): "pr" | "date" | null {
  if (o.status === "waiting" && o.recheckChosen && o.recheckChosen === o.recheckAt && Date.parse(o.recheckAt) > now) return "date";
  const prs = o.afterPrs.flatMap(k => w.prs.find(p => p.key === k) ?? []);
  if (prs.some(p => prSettled(p) === "CLOSED")) return null;
  const open = prs.filter(p => !prSettled(p));
  const needsAuthor = (p: Pr) => {
    if (someoneElses(p.snapshot)) return false;
    const f = prFacts(p, w.prs);
    return f.checks === "failed" || f.checks === "cancelled" || f.conflict || f.asks || f.merge || f.draft && o.status === "working";
  };
  return open.length && !open.some(needsAuthor) ? "pr" : null;
}

type Due = { w: Workspace; o: Obligation; rec: TaskWake; task: WakeTask; to: string; step: number };

/**
 * One pass over every tracked workspace: the book's next state, the wakes to send now, and the due wakes that wait
 * (each reason once). `workspaces` are State.workspaces; tasks are read through taskBacking, so this is off whenever
 * What moves a task is (no `taskAgents`, or `taskMovers === false`).
 */
export function planWakes(workspaces: readonly Workspace[], saved: WakeBook, settings: WakeSettings, now: number, opts: { clockOnly?: boolean } = {}): WakePlan {
  const mode = settings.dryRun ? "dry-run" : "live";
  const book: WakeBook = saved.mode === mode ? structuredClone(saved) as WakeBook : emptyWakeBook(settings.dryRun);
  const at = new Date(now).toISOString();
  const stopMs = settings.stopMinutes * 60_000, escalateMs = settings.escalateMinutes * 60_000;
  const holds: WakeHold[] = [];
  const hold = (rec: TaskWake, h: WakeHold) => { if (rec.held !== `${h.why}:${h.to ?? ""}`) { rec.held = `${h.why}:${h.to ?? ""}`; holds.push(h); } };
  const seen = new Set<string>();
  const due: Due[] = [];
  const quiet: { w: Workspace; open: number; tasks: { rec: TaskWake; task: WakeTask }[] }[] = [];

  for (const w of workspaces) {
    if (!w.enable_tracking || w.archived || w.taskMovers === false || !w.taskAgents) continue;
    const agents = w.taskAgents as Readonly<Record<string, MoverAgent>>;
    const open = w.obligations.filter(o => movable(o) && !o.movedTo);
    let allQuiet = open.length > 0;
    const quietTasks: { rec: TaskWake; task: WakeTask }[] = [];
    for (const o of open) {
      const key = wakeKey(w.id, o.id);
      seen.add(key);
      const b = taskBacking(o as unknown as ListObligation, w as unknown as Pick<ListWorkspace, "obligations" | "prs" | "questions" | "repo">, agents, now);
      let rec = book.tasks[key];
      if (!b.stopped) {
        allQuiet = false;
        // Moving again: the record stays while the move is short, so a wake answered by one turn that leaves nothing
        // behind goes on up the ladder instead of starting over (never a loop of first wakes).
        if (rec) { rec.movedAt ??= at; delete rec.held; if (now - Date.parse(rec.movedAt) >= escalateMs) delete book.tasks[key]; }
        continue;
      }
      if (!rec) rec = book.tasks[key] = { stoppedAt: at, level: 0 };
      // What the main agent heard stays heard: a turn that left nothing behind is no new stop (the record goes once the task moved for escalateMs).
      else if (rec.movedAt) { delete rec.movedAt; delete rec.recheckHold; delete rec.wakeFrom; rec.stoppedAt = at; }
      if (rec.recheckHold === undefined && o.status === "waiting" && o.recheckAt && Date.parse(o.recheckAt) > now) rec.recheckHold = o.recheckAt;
      // Clock only (the wakes' switch off, the nothing-moving list on): the stop clock and its hold, no ladder.
      if (opts.clockOnly) { allQuiet = false; continue; }
      const waits = waitsNow(o, w, now);
      if (waits) {
        allQuiet = false;
        rec.waitsSince ??= at;
        hold(rec, { workspaceId: w.id, taskId: o.id, to: null, why: waits });
        if (now - Date.parse(rec.waitsSince) >= escalateMs) { rec.level = 0; delete rec.lastAt; delete rec.lastTo; delete rec.toldMain; }
        continue;
      }
      if (rec.waitsSince) { delete rec.waitsSince; delete rec.held; rec.wakeFrom = at; }
      const leaf = b.stopped.agentId;
      const task: WakeTask = { workspaceId: w.id, taskId: o.id, title: o.title, agentId: leaf, agentTitle: leaf ? name(agents[leaf]) : null, agentState: leaf ? agents[leaf]?.state ?? null : null, jobEnded: !!(leaf && agents[leaf]?.jobEnded), stoppedAt: rec.stoppedAt, level: rec.level, from: null, status: o.status, prs: o.afterPrs.flatMap(k => w.prs.find(p => p.key === k) ?? []).filter(p => !prSettled(p)).map(p => prFacts(p, w.prs)) };
      if (now - Math.max(Date.parse(rec.stoppedAt), rec.wakeFrom ? Date.parse(rec.wakeFrom) : 0) < stopMs) { allQuiet = false; continue; }
      quietTasks.push({ rec, task });
      if (rec.lastAt && now - Date.parse(rec.lastAt) < escalateMs) continue;
      const ladder = wakeLadder(o, leaf, agents, w.mainAgentId);
      let step = rec.level, to: string | null = null;
      for (; step < ladder.length; step++) {
        const id = ladder[step]!;
        const a = agents[id];
        // Unknown (the directory hasn't answered yet): wait, never guess past it.
        if (!a) { hold(rec, { workspaceId: w.id, taskId: o.id, to: id, why: "unknown" }); break; }
        // a-wake-never-reaches-an-archived-or-held-agent: archived moves one level up; a hold waits for its end.
        if (a.state === "archived") { hold(rec, { workspaceId: w.id, taskId: o.id, to: id, why: "archived" }); continue; }
        if (a.paused) { hold(rec, { workspaceId: w.id, taskId: o.id, to: id, why: "held" }); break; }
        to = id; break;
      }
      if (step >= ladder.length) { rec.level = step; hold(rec, { workspaceId: w.id, taskId: o.id, to: null, why: "top" }); continue; }
      if (!to) continue;
      if (rec.lastTo && rec.lastTo !== to) task.from = name(agents[rec.lastTo], "the agent below");
      due.push({ w, o, rec, task, to, step });
    }
    if (allQuiet) quiet.push({ w, open: open.length, tasks: quietTasks });
  }
  for (const key of Object.keys(book.tasks)) if (!seen.has(key)) delete book.tasks[key];

  // wakes-are-capped-per-agent: the last hour's wakes per agent.
  for (const [id, times] of Object.entries(book.sent)) {
    const recent = times.filter(t => now - Date.parse(t) < HOUR);
    if (recent.length) book.sent[id] = recent; else delete book.sent[id];
  }
  const capped = (id: string) => (book.sent[id]?.length ?? 0) >= settings.perHour;
  const wakes: Wake[] = [];
  const send = (kind: Wake["kind"], w: Workspace, to: string, tasks: WakeTask[], open?: number) => {
    const agents = w.taskAgents as Readonly<Record<string, MoverAgent>>;
    (book.sent[to] ??= []).push(at);
    wakes.push({ workspaceId: w.id, to, toTitle: agents[to]?.title?.trim() || null, kind, tasks, text: wakeText(kind, tasks, now, open), messageId: `wake-${id8(to)}-${w.id}-${now.toString(36)}`, at });
  };
  const mark = (d: Pick<Due, "rec" | "to" | "step">) => { d.rec.level = d.step + 1; d.rec.lastAt = at; d.rec.lastTo = d.to; delete d.rec.held; };

  // Nothing moves any open task: one list to the main agent, each task once per stop, at most once per nothingMovesHours.
  // Its own due wakes fold in.
  for (const q of quiet) {
    const main = q.w.mainAgentId;
    const last = q.w.id in book.main ? Date.parse(book.main[q.w.id]!) : NaN;
    const news = q.tasks.filter(t => !t.rec.toldMain);
    if (!news.length || !main || Number.isFinite(last) && now - last < settings.nothingMovesHours * HOUR) continue;
    const a = (q.w.taskAgents as Readonly<Record<string, MoverAgent>>)[main];
    if (!a || a.state === "archived" || a.paused || capped(main)) continue;
    book.main[q.w.id] = at;
    for (const t of news) t.rec.toldMain = at;
    send("nothing-moves", q.w, main, news.map(t => t.task), q.open);
  }
  // One wake per agent per workspace and pass, every due task listed; over the cap they wait and fold into the next.
  const groups = new Map<string, Due[]>();
  for (const d of due) {
    // The main agent's step of a task its nothing-moves list already named this stop: done, without a second message.
    if (d.to === d.w.mainAgentId && d.rec.toldMain) { mark(d); continue; } const k = `${d.w.id}\n${d.to}`; const g = groups.get(k); if (g) g.push(d); else groups.set(k, [d]);
  }
  for (const g of groups.values()) {
    const { w, to } = g[0]!;
    if (capped(to)) { for (const d of g) hold(d.rec, { workspaceId: w.id, taskId: d.o.id, to, why: "capped" }); continue; }
    for (const d of g) { mark(d); if (to === w.mainAgentId) d.rec.toldMain = at; }
    send("owner", w, to, g.map(d => d.task));
  }
  for (const id of Object.keys(book.main)) if (!workspaces.some(w => w.id === id)) delete book.main[id];
  return { book, wakes, holds };
}

/** workspace_status `wakes` (agent parity): each open task's wake record in this workspace, by 8-character id. */
export function wakesView(book: WakeBook, workspaceId: string, agents: Readonly<Record<string, MoverAgent>> | undefined) {
  return Object.entries(book.tasks).filter(([k]) => k.startsWith(`${workspaceId}:`)).map(([k, r]) => ({
    id: id8(k.slice(workspaceId.length + 1)), stoppedSince: r.stoppedAt, level: r.level,
    ...(r.lastAt ? { lastWake: { at: r.lastAt, to: r.lastTo ? name(agents?.[r.lastTo], r.lastTo.slice(0, 8)) : null, dryRun: book.mode === "dry-run" } } : {}),
    ...(r.held ? { waits: r.held.split(":")[0] } : {}),
  }));
}
