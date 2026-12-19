import type { ListObligation as Obligation, ListWorkspace as Workspace } from "./list";
import { checksState, mergeQueued, prReference } from "./pr-status";
import { finishedPr } from "./finished";
import { fullRefOf } from "./forge";
import { triggerWaits } from "./task-trigger";

/**
 * What moves a task (working-means-something-is-moving, docs/coordination.md "What moves a task"). A task's stored
 * status is only what an agent last wrote; the row says what is moving it now, computed per pass from facts Follow-up
 * already holds, never from words an agent typed:
 *  - an agent: the task's owner (`workingAgentId`), the agents linked to it (`linked`, a-hand-off-carries-its-task) and
 *    every agent below those (Paseo's `parentAgentId`), while it runs or waits on work that is still alive;
 *  - a PR: an open `afterPrs` entry whose checks run, that sits in a merge queue, or whose registered agent runs
 *    (a-queue-claim-is-a-fact: "with <agent>" only for the agent that registered it);
 *  - the developer: an open question about the task;
 *  - a time: a check-back trigger not sent yet;
 *  - a Session Guard pause of one of its agents;
 *  - an outside wait: `waitsFor`, an upstream issue or PR the agent named.
 * Nothing moving: the row says "Stopped <age> · <agent> idle", never "working".
 *
 * Pure: the worker reads the directory snapshot (server/daemon.ts observe) into `Workspace.taskAgents` and every
 * surface reads this one function. The "What moves a task" switch (`enable_task_movers`) turns it off; rows then
 * read as before (the recorded agent only).
 */

/** A background job counts as moving only while it is alive: one whose end reached the timeline with no reply after it,
 * on an agent idle this long, has stopped (waiting-is-working-only-while-the-wait-is-alive). */
export const ENDED_JOB_IDLE_MS = 5 * 60_000;
/** Timeline items the worker reads for that check (the newest ones). */
export const ENDED_JOB_TAIL = 8;
/** How deep the agents below an owner are followed, and how many agents one workspace's tasks read at most. */
export const MOVER_DEPTH = 6;
export const MOVER_AGENTS_MAX = 120;

export type MoverKind = "agent" | "pr" | "question" | "time" | "pause" | "outside";
export type Mover = { kind: MoverKind; text: string; agentId?: string };
/** What the directory says about an agent a task reads (Workspace.taskAgents). */
export type MoverAgent = {
  title: string | null; state: "working" | "idle" | "closed" | "archived";
  /** Paseo's parentAgentId. */
  parentAgentId?: string | null;
  /** Its last activity (Paseo's updatedAt), for the stopped line's age. */
  since?: string | null;
  /** A Session Guard pause holds it. */
  paused?: true;
  /** Its only work was a background job that ended with nothing after it: idle, not working. */
  jobEnded?: true;
};
export type Backing = {
  movers: Mover[];
  /** The deepest agent at work, which the row names. */
  leaf: string | null;
  /** Nothing moves it: the agent the row names and since when nothing has moved. */
  stopped: { agentId: string | null; since: string | null } | null;
};

const name = (a: MoverAgent | undefined) => a?.title?.trim() || "Agent";
const open = (o: Pick<Obligation, "status">) => o.status !== "done" && o.status !== "waived";
/** The tasks whose movers are read: open ones an agent may be moving. */
export const movable = (o: Pick<Obligation, "status">) => o.status === "working" || o.status === "waiting";

/**
 * The agents a workspace's tasks read, for the directory pass: each movable task's owner, linked agents and the agents
 * that registered its PRs, then everything below the owners and linked agents. `children` maps a parent to its agents.
 */
export function moverAgentIds(w: Pick<Workspace, "obligations" | "prs">, children: (id: string) => readonly string[]): string[] {
  // What is returned and what is expanded are kept apart, so an agent first met as a PR's registrant is still
  // expanded when a task names it as owner, whatever the task order (CodeRabbit on #978).
  const out = new Set<string>();
  const expanded = new Set<string>();
  const roots: string[] = [];
  for (const o of w.obligations) {
    if (!movable(o)) continue;
    for (const id of [o.workingAgentId, ...(o.linked ?? []).map(l => l.agentId)]) if (id && !expanded.has(id)) { out.add(id); expanded.add(id); roots.push(id); }
    for (const key of o.afterPrs) { const p = w.prs.find(p => p.key === key); if (p?.registeredAgentId) out.add(p.registeredAgentId); }
  }
  let level = roots;
  for (let depth = 0; depth < MOVER_DEPTH && level.length && out.size < MOVER_AGENTS_MAX; depth++) {
    const next: string[] = [];
    for (const id of level) for (const child of children(id)) {
      if (expanded.has(child) || out.size >= MOVER_AGENTS_MAX && !out.has(child)) continue;
      out.add(child); expanded.add(child); next.push(child);
    }
    level = next;
  }
  return [...out];
}

/**
 * waiting-is-working-only-while-the-wait-is-alive: whether an idle agent's background job ended with nothing after it.
 * Claude Code puts a job's end in the timeline as a `task_notification` tool call and answers it in a new turn; when
 * that turn never ran (Session Guard cancelled it, 2026-12-16) the end is the newest item, and Paseo can still count
 * the job. `items` is the timeline tail, oldest first; `count` is how many jobs Paseo still counts.
 */
export function jobEndedUnheard(items: readonly unknown[], count = 1): boolean {
  // Every job Paseo still counts must have its end among the unanswered trailing notifications: with two counted and
  // one end at the tail, the other job may still run, and the agent stays working (CodeRabbit on #978).
  let ends = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i] as { type?: unknown; name?: unknown } | undefined;
    if (it?.type !== "tool_call" || it.name !== "task_notification") break;
    ends++;
  }
  return ends > 0 && ends >= count;
}

/** "owner/repo#12" for a GitHub or GitLab issue or PR link, else the link's host and path, short. */
export function waitsForText(url: string): string {
  const m = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/(?:-\/)?(?:pull|issues|merge_requests)\/(\d+)/i.exec(url);
  if (m) return fullRefOf(m[1]!, m[2]!);
  const short = url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return short.length <= 48 ? short : `${short.slice(0, 47)}…`;
}

const agoText = (since: string | null, now: number) => {
  const at = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(at)) return null;
  const m = Math.max(0, Math.floor((now - at) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
};

/** Every agent that may move this task, with how far below an owner or linked agent it sits. */
function agentsOf(o: Obligation, w: Pick<Workspace, "obligations">, agents: Readonly<Record<string, MoverAgent>>): { id: string; depth: number }[] {
  const own = new Set((o.linked ?? []).map(l => l.agentId));
  // An agent linked to another open task moves that one, not this (its parent's other tasks).
  const elsewhere = new Set(w.obligations.filter(t => t.id !== o.id && open(t)).flatMap(t => (t.linked ?? []).map(l => l.agentId)).filter(id => !own.has(id)));
  const roots = [o.workingAgentId, ...own].filter((id): id is string => !!id);
  const children = new Map<string, string[]>();
  for (const [id, a] of Object.entries(agents)) if (a.parentAgentId) { const list = children.get(a.parentAgentId) ?? []; list.push(id); children.set(a.parentAgentId, list); }
  const seen = new Map<string, number>(roots.map(id => [id, 0]));
  let level = roots;
  for (let depth = 1; depth <= MOVER_DEPTH && level.length; depth++) {
    const next: string[] = [];
    for (const id of level) for (const child of children.get(id) ?? []) if (!seen.has(child) && !elsewhere.has(child)) { seen.set(child, depth); next.push(child); }
    level = next;
  }
  return [...seen].map(([id, depth]) => ({ id, depth }));
}

/** What moves a task now (see the module comment). */
export function taskBacking(o: Obligation, w: Pick<Workspace, "obligations" | "prs" | "questions" | "repo"> & { parkedWakes?: boolean }, agents: Readonly<Record<string, MoverAgent>>, now: number): Backing {
  const movers: Mover[] = [];
  const candidates = agentsOf(o, w, agents);
  const working = candidates.filter(c => agents[c.id]?.state === "working").sort((a, b) => b.depth - a.depth);
  for (const c of working) movers.push({ kind: "agent", text: `${name(agents[c.id])} working`, agentId: c.id });
  const questions = (w.questions ?? []).filter(q => q.taskId === o.id && !q.answer && !q.closed);
  for (const q of questions) movers.push({ kind: "question", text: `Waits on you (${q.id})` });
  for (const key of o.afterPrs) {
    const p = w.prs.find(p => p.key === key);
    if (!p || finishedPr(p)) continue;
    const ref = `PR ${prReference(p, w.repo)}`;
    const owner = p.registeredAgentId ? agents[p.registeredAgentId] : undefined;
    if (p.snapshot && checksState(p.snapshot) === "running") movers.push({ kind: "pr", text: `${ref} · checks running` });
    else if (mergeQueued(p)) movers.push({ kind: "pr", text: `${ref} · in the merge queue` });
    // a-queue-claim-is-a-fact: "with <agent>" names only the agent that registered the PR, and only while it runs.
    else if (owner?.state === "working") movers.push({ kind: "pr", text: `${ref} · with ${name(owner)}`, agentId: p.registeredAgentId! });
  }
  const paused = candidates.find(c => agents[c.id]?.paused);
  if (paused) movers.push({ kind: "pause", text: "Paused by Session Guard", agentId: paused.id });
  // parked-names-its-wake: a trigger moves the task only while it can still fire (shared/task-trigger.ts triggerWaits).
  // A check-back moves a task only while it can fire: Follow-up for the task on (scheduled-tasks.ts runs no other).
  if (w.parkedWakes === false ? o.enable_follow_up && o.trigger && !o.trigger.sentAt && !o.trigger.notSent : triggerWaits(o, w, now)) movers.push({ kind: "time", text: "Check-back set" });
  if (o.waitsFor) movers.push({ kind: "outside", text: `Waits for ${waitsForText(o.waitsFor.url)}` });
  const leaf = working[0]?.id ?? null;
  if (movers.length) return { movers, leaf, stopped: null };
  // Nothing moves it: the row names the agent to look at (one whose job ended unheard, else a linked builder or one below
  // the owner before the owner, else the newest) and how long nothing has moved.
  const rank = (id: string, depth: number) => (agents[id]!.jobEnded ? 4 : 0) + (depth > 0 || (id !== o.workingAgentId) ? 2 : 0);
  const known = candidates.filter(c => agents[c.id]).sort((a, b) => rank(b.id, b.depth) - rank(a.id, a.depth) || b.depth - a.depth || (agents[b.id]!.since ?? "").localeCompare(agents[a.id]!.since ?? ""));
  const sinces = [o.updatedAt, ...known.map(c => agents[c.id]!.since)].filter((s): s is string => !!s && Number.isFinite(Date.parse(s)));
  const since = sinces.length ? sinces.reduce((a, b) => (a > b ? a : b)) : null;
  return { movers, leaf, stopped: { agentId: known[0]?.id ?? null, since } };
}

/** The stopped line: "Stopped 20m ago · Builder idle", or without an age when none is known. */
export function stoppedText(agent: MoverAgent | undefined, since: string | null, now: number, word: string): string {
  const age = agoText(since, now);
  return `Stopped${age ? ` ${age}` : ""} · ${name(agent)} ${word}${agent?.jobEnded ? ", its job ended" : ""}`;
}

/** workspace_status `moving`: each open task's row and movers, by 8-character id (agent parity for the rows). */
export function movingView(w: Pick<Workspace, "obligations" | "prs" | "questions" | "repo" | "taskAgents">, rowText: (o: Obligation) => string, now: number) {
  const agents = (w.taskAgents ?? {}) as Readonly<Record<string, MoverAgent>>;
  return w.obligations.filter(movable).map(o => {
    const b = taskBacking(o as Obligation, w, agents, now);
    const movers = b.movers.map(m => clip(m.text));
    return {
      id: o.id.slice(0, 8), row: clip(rowText(o as Obligation)), movers: movers.slice(0, MOVING_MOVERS_MAX),
      ...(movers.length > MOVING_MOVERS_MAX ? { moversMore: movers.length - MOVING_MOVERS_MAX } : {}),
      ...(b.stopped ? { stoppedSince: b.stopped.since } : {}),
    };
  });
}

/** Every agent that may move a task (owner, linked agents and the agents below them), for checks outside the movers (a live check watch, shared/task-nudges.ts). */
export function taskAgentIds(o: Obligation, w: Pick<Workspace, "obligations">, agents: Readonly<Record<string, MoverAgent>>): string[] {
  return agentsOf(o, w, agents).map(c => c.id);
}

/** workspace_status `moving` is bounded: a few movers per task (each line clipped), a page of tasks. */
export const MOVING_MOVERS_MAX = 3;
export const MOVING_TEXT_MAX = 120;
export const MOVING_PAGE = 20;
const clip = (t: string) => t.length <= MOVING_TEXT_MAX ? t : `${t.slice(0, MOVING_TEXT_MAX - 1)}…`;

/**
 * One page of `moving` (CodeRabbit on #978: it rode workspace_status as fixed extra data the budget couldn't shrink).
 * The default is the first MOVING_PAGE; `live="tasks"` with offset/limit pages it like the live tasks, and
 * `movingMore` says how many are left and how to read them.
 */
export function movingPage<T>(all: readonly T[], page: { offset?: number; limit?: number } = {}) {
  const offset = Math.max(0, page.offset ?? 0), limit = Math.max(1, Math.min(page.limit ?? MOVING_PAGE, MOVING_PAGE));
  const moving = all.slice(offset, offset + limit);
  const left = all.length - offset - moving.length;
  return {
    ...(moving.length ? { moving } : {}),
    ...(left > 0 ? { movingMore: { count: left, next: `workspace_status detail="full" live="tasks" offset=${offset + moving.length}` } } : {}),
  };
}
