import { z } from "zod";
import { finishedTask } from "./finished";
import { lazySchema } from "./lazy-schema";
import { isAgentNote, messageSender } from "./message-sender";
import type { Workspace } from "./model";

/**
 * An agent that goes quiet is heard about (an-agent-that-goes-quiet-is-heard, docs/coordination.md "When nothing moves
 * a task"). The task checks (shared/task-movers.ts) start from tasks, so an agent on no task could end its work, fail
 * or be cut off by a restart and nobody heard. Two cases, both planned with the stopped-task wakes (their switch, dry
 * run, minutes and cap):
 *
 * - quiet: an agent another agent started, whose last turn did work for an agent, then nothing for `stopMinutes`: no
 *   turn, no job, no agent below it at work, no word to the agent that started it, no task update. The agent that
 *   started it hears once. If that one runs no turn for `escalateMinutes`, the next one up hears once; then none.
 * - lost job: an agent idle on a background job whose job is gone with no turn after it (Paseo counts jobs in memory
 *   only, so a restart forgets them). That agent itself gets one message.
 *
 * Only agents seen at work since this shipped are ever listed: one already idle never is. Pure: server/task-wakes.ts
 * keeps the book, reads the timelines asked for here (loaded agents only) and sends.
 */
export const LOST_JOB_MS = 5 * 60_000;
/** Messages about lost jobs in one pass: a restart can end many at once, and each one opens an agent. */
export const LOST_JOBS_PER_PASS = 5;
const LADDER_MAX = 12;
/** How many agents hear about one quiet agent: the one that started it, then one above. */
const HEARERS_MAX = 2;

/** An agent as the directory has it, reduced to what this reads. */
export type AgentRow = {
  id: string; title: string | null; parentAgentId: string | null; workspaceId: string | null; archived: boolean;
  /** Mid-turn or starting. */
  live: boolean;
  /** Idle, but something will bring it back: a job, an agent it awaits, a heartbeat, a permission, its own open question or a check watch. */
  waits: boolean;
  /** Its own background jobs Paseo still counts (heartbeats left out). */
  jobs: number;
  /** A Session Guard pause holds it. */
  held: boolean;
  failed: boolean;
};
export const quietAgentSchema = lazySchema(() => z.object({
  /** Absent while it is at work. */
  stoppedAt: z.string().optional(),
  title: z.string().nullable().optional(),
  workspaceId: z.string().optional(),
  /** When its last turn ended, from its timeline; absent until that turn is read. */
  endedAt: z.string().optional(),
  level: z.number().int().min(0).max(64).default(0),
  heard: z.number().int().min(0).max(HEARERS_MAX).default(0),
  lastAt: z.string().optional(), lastTo: z.string().optional(),
}));
export const agentJobSchema = lazySchema(() => z.object({ count: z.number().int().min(1), goneAt: z.string().optional() }));
export type QuietAgent = z.infer<typeof quietAgentSchema>;
export type AgentJob = z.infer<typeof agentJobSchema>;
export type QuietBook = { agents: Record<string, QuietAgent>; jobs: Record<string, AgentJob>; sent: Record<string, string[]> };

export type QuietLine = { id: string; title: string; idleSince: string; failed: boolean; startedBy: string | null; heardBy: string | null };
export type QuietWake = { kind: "agents" | "job"; workspaceId: string; to: string; toTitle: string | null; agents: QuietLine[]; text: string };
/** Why a quiet agent is not news after all. */
export type QuietWhy = "unread" | "told" | "asked-by-another" | "no-work" | "heard" | "on-a-task" | "acted" | "top";
/** A timeline read the worker owes: the stopped agent's last turn (first), and whether its starter heard since. */
export type QuietRead = { key: string; id: string; parentId: string; first: boolean; since: string };
/** `unread`: a timeline that failed too often to say (server/task-wakes.ts gives up on it). */
export type QuietAnswer = { turn?: TurnRead; heard: boolean; endedAt?: string; unread?: boolean };
export type QuietPlan = { wakes: QuietWake[]; reads: QuietRead[]; settled: { id: string; why: QuietWhy }[] };

type Item = { type?: unknown; name?: unknown; callId?: unknown; text?: unknown; agentMessage?: { event?: unknown; sender?: { id?: unknown } }; detail?: Record<string, unknown> };
export type TimelineEntry = { item: unknown; timestamp?: string };
export type TurnRead = "quiet" | "told" | "asked-by-another" | "no-work";
const id8 = (id: string) => id.slice(0, 8);
/** What Paseo writes into a timeline as tool calls: a job ended, a watched pull request moved, a heartbeat. No work of the agent's. */
const PASEO_NOTES = new Set(["task_notification", "change_request_update", "heartbeat"]);
const toolCall = (i: Item) => i.type === "tool_call" && !isAgentNote(i) && !PASEO_NOTES.has(String(i.name));
/** What a tool call was asked, never what it answered: a list of agents names everyone. */
const asked = (i: Item) => { const { output: _o, content: _c, text: _t, ...input } = i.detail ?? {}; return JSON.stringify(input); };

/**
 * What an agent's last work was, from the end of its timeline: the turns since the last message somebody sent it (a
 * job's end, a watched pull request or a finish notice starts a turn too, but gives it no new work). `quiet` is work
 * `parentId` asked for that ended without a word to it and without a task update. Asked by another agent, its starter is
 * owed nothing, unless the work was cut off: it ends in a tool call, not in the agent's own words.
 */
export function readTurn(items: readonly unknown[], parentId: string): TurnRead {
  let from = -1, asker: string | null = parentId;
  for (let n = items.length - 1; n >= 0; n--) {
    const i = items[n] as Item;
    if (isAgentNote(i)) { if ((i.agentMessage?.event ?? "message") !== "message") continue; asker = String(i.agentMessage?.sender?.id ?? parentId); from = n; break; }
    if (i.type === "user_message") { const s = messageSender(String(i.text ?? "")); asker = s.kind === "agent" ? s.agentId : null; from = n; break; }
    if (i.type === "tool_call" && i.name === "heartbeat") { asker = null; from = n; break; }
  }
  if (!asker) return "asked-by-another";
  const calls = (items.slice(from + 1) as Item[]).filter(toolCall);
  if (calls.some(i => /update_obligation$/.test(String(i.name)) || asked(i).includes(id8(parentId)) || asker !== parentId && asked(i).includes(id8(asker!)))) return "told";
  if (!calls.length) return "no-work";
  return asker === parentId || toolCall(items.at(-1) as Item) ? "quiet" : "asked-by-another";
}

/** Whether `agentId` came up in its starter's own timeline since `since`: a message or finish notice from it, a call about it, or a `paseo run` that waited for it. */
export function heardOf(entries: readonly TimelineEntry[], agentId: string, since: string): boolean {
  const key = id8(agentId), at = Date.parse(since);
  return entries.some(e => {
    const i = e.item as Item;
    const command = String(i.detail?.command ?? "");
    if (/\bpaseo\s+(run|wait)\b/.test(command) && !/\s(-d|--detach|--background)\b/.test(command) && `${command}${String(i.detail?.output ?? "")}`.includes(key)) return true;
    if (e.timestamp && Date.parse(e.timestamp) < at) return false;
    if (isAgentNote(i)) return i.agentMessage?.sender?.id === agentId;
    return i.type === "user_message" ? String(i.text ?? "").includes(key) : toolCall(i) && asked(i).includes(key);
  });
}

const minutes = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
const ONE = "Read its last turn, then give it its next step, finish the work yourself, or archive it if nothing is left.";
const MANY = "For each one: read its last turn, then give it its next step, finish the work yourself, or archive it if nothing is left.";
const quietLine = (a: QuietLine, now: number) => `${a.title} (${id8(a.id)}), ${a.startedBy ? `started by ${a.startedBy}` : "which you started"}, has been idle for ${minutes(now - Date.parse(a.idleSince))} without a word${a.failed ? "; its last turn failed" : ""}${a.heardBy ? `; ${a.heardBy} was told and hasn't acted` : ""}.`;
export const quietText = (agents: readonly QuietLine[], now: number) => agents.length === 1
  ? `Follow-up: ${quietLine(agents[0]!, now)} ${ONE}`
  : [`Follow-up: ${agents.length} agents went idle without a word:`, ...agents.map(a => `- ${quietLine(a, now)}`), MANY].join("\n");
export const lostJobText = (count: number) => `Follow-up: ${count === 1 ? "your background job is" : `your ${count} background jobs are`} no longer running and no result reached you; a restart can end a job without a word. Check what ${count === 1 ? "it" : "they"} finished, then go on from there.`;

/**
 * One pass: updates `book.agents` and `book.jobs`, and says what to send and which timelines to read. `started` are the
 * agents that started a turn since the last pass (a turn can start and end between two); `answers` the finished reads,
 * by key. `watches` and questions are folded into `AgentRow.waits` by the worker.
 */
export function planQuiet(rows: readonly AgentRow[], workspaces: readonly Workspace[], book: QuietBook, o: { stopMs: number; escalateMs: number; perHour: number; started: ReadonlySet<string>; answers: ReadonlyMap<string, QuietAnswer> }, now: number): QuietPlan {
  const at = new Date(now).toISOString();
  const byId = new Map(rows.map(r => [r.id, r]));
  const plan: QuietPlan = { wakes: [], reads: [], settled: [] };
  const followed = new Set(workspaces.filter(w => w.enable_tracking && !w.archived && w.taskMovers !== false).map(w => w.id));
  const mains = new Set(workspaces.map(w => w.mainAgentId));
  const onTask = new Set(workspaces.filter(w => w.enable_tracking && !w.archived).flatMap(w => w.obligations.filter(t => !finishedTask(t)).flatMap(t => [t.workingAgentId, ...(t.linked ?? []).map(l => l.agentId)])).filter((id): id is string => !!id && !mains.has(id)));
  /** The agents above one, nearest first. */
  const above = (id: string) => { const out: string[] = []; for (let p = byId.get(id)?.parentAgentId ?? null; p && !out.includes(p) && p !== id && out.length < LADDER_MAX; p = byId.get(p)?.parentAgentId ?? null) out.push(p); return out; };
  const active = (r: AgentRow) => r.live || r.waits;
  const ran = (id: string) => o.started.has(id) || !!byId.get(id)?.live;
  /** The agents with one at work, or one that itself just went quiet, somewhere below. */
  const busyBelow = new Set<string>(), quietBelow = new Set<string>();
  for (const r of rows) if (!r.archived && active(r)) for (const p of above(r.id)) busyBelow.add(p);
  const homeOf = (r: AgentRow) => [r.parentAgentId ? byId.get(r.parentAgentId)?.workspaceId : null, r.workspaceId].find(id => !!id && followed.has(id)) ?? null;
  const capped = (id: string) => (book.sent[id]?.filter(t => now - Date.parse(t) < 3_600_000).length ?? 0) >= o.perHour;
  const send = (kind: QuietWake["kind"], workspaceId: string, to: string, agents: QuietLine[], text: string) => {
    (book.sent[to] ??= []).push(at);
    plan.wakes.push({ kind, workspaceId, to, toTitle: byId.get(to)?.title?.trim() || null, agents, text });
  };
  const settle = (id: string, why: QuietWhy) => { delete book.agents[id]; plan.settled.push({ id, why }); };

  // A job that is gone, with no turn since: its agent hears it.
  let lost = 0;
  for (const id of Object.keys(book.jobs)) if (!byId.has(id)) delete book.jobs[id];
  for (const r of rows) {
    const job = book.jobs[r.id];
    const home = r.archived ? null : homeOf(r);
    if (!home || ran(r.id)) { delete book.jobs[r.id]; continue; }
    if (r.jobs > 0) { if (job?.count !== r.jobs || job.goneAt) book.jobs[r.id] = { count: r.jobs }; continue; }
    if (!job) continue;
    job.goneAt ??= at;
    if (now - Date.parse(job.goneAt) < LOST_JOB_MS || r.held || capped(r.id) || lost >= LOST_JOBS_PER_PASS) continue;
    lost++; delete book.jobs[r.id];
    send("job", home, r.id, [], lostJobText(job.count));
  }

  // An agent another agent started: at work, or since when it isn't.
  for (const r of rows) {
    const home = r.archived || !r.parentAgentId || mains.has(r.id) ? null : homeOf(r);
    if (!home) { delete book.agents[r.id]; continue; }
    const rec = book.agents[r.id];
    if (active(r) || r.held || rec && busyBelow.has(r.id)) { if (!rec || rec.stoppedAt) book.agents[r.id] = { level: 0, heard: 0 }; continue; }
    if (o.started.has(r.id) || rec && !rec.stoppedAt) book.agents[r.id] = { stoppedAt: at, title: r.title, workspaceId: home, level: 0, heard: 0 };
  }
  for (const id of Object.keys(book.agents)) if (book.agents[id]!.stoppedAt && byId.has(id)) for (const p of above(id)) quietBelow.add(p);

  const groups = new Map<string, { to: string; home: string; lines: QuietLine[] }>();
  for (const [id, rec] of Object.entries(book.agents)) {
    const r = byId.get(id);
    if (!r) { delete book.agents[id]; continue; }
    if (!rec.stoppedAt) continue;
    if ([id, ...above(id)].some((a, i, all) => onTask.has(a) && !all.slice(0, i).some(b => mains.has(b)))) { settle(id, "on-a-task"); continue; }
    const read = (first: boolean) => {
      const key = `${id}@${rec.stoppedAt}${first ? "" : ":due"}`, answer = o.answers.get(key);
      if (!answer) plan.reads.push({ key, id, parentId: r.parentAgentId!, first, since: rec.endedAt ?? rec.stoppedAt! });
      return answer;
    };
    if (!rec.endedAt) {
      const a = read(true);
      if (!a) continue;
      if (a.unread) { settle(id, "unread"); continue; }
      if (a.turn && a.turn !== "quiet") { settle(id, a.turn); continue; }
      if (a.heard) { settle(id, "heard"); continue; }
      rec.endedAt = a.endedAt ?? rec.stoppedAt;
    }
    // Whoever was told ran a turn since: it is in that agent's hands.
    if (rec.lastTo && ran(rec.lastTo)) { settle(id, "acted"); continue; }
    if (now - Date.parse(rec.stoppedAt) < o.stopMs || rec.lastAt && now - Date.parse(rec.lastAt) < o.escalateMs) continue;
    // The one below first: what it was waiting for may be exactly that.
    if (quietBelow.has(id)) continue;
    const ladder = above(id);
    let step = rec.level;
    while (step < ladder.length && (byId.get(ladder[step]!)?.archived ?? true)) step++;
    if (step >= ladder.length || rec.heard >= HEARERS_MAX) { settle(id, "top"); continue; }
    const to = ladder[step]!;
    if (byId.get(to)!.held || capped(to)) continue;
    if (!rec.heard) { const a = read(false); if (!a) continue; if (a.unread) { settle(id, "unread"); continue; } if (a.heard) { settle(id, "heard"); continue; } }
    const name = (a: string | undefined) => a ? byId.get(a)?.title?.trim() || "its agent" : null;
    const key = `${to}\n${rec.workspaceId}`;
    const group = groups.get(key) ?? { to, home: rec.workspaceId ?? homeOf(r)!, lines: [] };
    group.lines.push({ id, title: r.title?.trim() || "An agent", idleSince: rec.endedAt, failed: r.failed, startedBy: to === r.parentAgentId ? null : name(r.parentAgentId!), heardBy: name(rec.lastTo) });
    groups.set(key, group);
    Object.assign(rec, { level: step + 1, heard: rec.heard + 1, lastAt: at, lastTo: to });
  }
  for (const g of groups.values()) send("agents", g.home, g.to, g.lines, quietText(g.lines, now));
  return plan;
}

/** workspace_status `quietAgents` (agent parity): the agents that went idle without a word, and who heard. */
export const quietView = (book: Pick<QuietBook, "agents">, workspaceId: string, dryRun: boolean) => Object.entries(book.agents)
  .filter(([, r]) => r.workspaceId === workspaceId && r.stoppedAt && r.endedAt)
  .map(([id, r]) => ({ id, title: r.title ?? null, idleSince: r.endedAt!, ...(r.lastAt ? { lastWake: { at: r.lastAt, to: r.lastTo!, dryRun } } : {}) }));
