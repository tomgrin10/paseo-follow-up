import type { OwnerRepair, Task, Workspace } from "./model";
import type { ListWorkspace } from "./list";
import { handedOff } from "./coordination";
import { finishedPr } from "./finished";
import { ownerRepairText } from "./agent-text.mjs";
import { backlogOnly, conditionId, holdsQueue, readSince, SETTLE_MS, UNACKNOWLEDGED_MS } from "./send-decision";
import { isRepair, sendItems } from "./send-words";

/**
 * A repair goes to the PR's own agent (invariant a-repair-goes-to-the-prs-agent). An open handed-off task's agent that
 * registered a PR has the context to fix it, so what Auto-send would send the main agent about that PR goes to that
 * agent, wherever it runs. It gets one try per condition; everything else stays with the main agent, as before:
 * Auto-send off, a hold, the backlog, a PR no single task's agent registered, an agent that is archived, gone or unused,
 * and a condition its try left open.
 *
 * The main agent's messages (batches) know nothing of this: while an entry here is open, `tasksFor` leaves its
 * conditions out of them. The agent has no batch to acknowledge; GitHub says what its turn fixed.
 */

/** What the pass read about an agent (no timeline read, so nothing wakes). Null: archived, gone, failed or unused. */
export type RepairAgent = { title: string | null; busy: boolean };
/** An agent Paseo couldn't be asked about has no entry: an open repair waits for the next read, a new one stays with the main agent. */
export type RepairAgents = Readonly<Record<string, RepairAgent | null>>;

/** How many settled entries a workspace keeps: they are what makes a condition's try the only one. */
export const OWNER_REPAIRS_KEPT = 40;
/** How long a finished try waits for GitHub to be read again before it is judged on the last read. */
export const OWNER_READ_MAX_MS = 15 * 60_000;
const OPEN: readonly OwnerRepair["state"][] = ["queued", "sending", "sent"];
export const openOwnerRepair = (r: Pick<OwnerRepair, "state">) => OPEN.includes(r.state);

/**
 * Each open PR's own agent: the working agent of the one open handed-off task whose agents (it, or one linked to the
 * task) registered the PR. A task that only lists the PR (`afterPrs`) may just wait for it, so that is never enough.
 * Two tasks with different agents are ambiguous: the PR stays with the main agent.
 */
export function prAgents(w: Pick<Workspace, "mainAgentId" | "prs" | "obligations" | "prRoutes">): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of w.prs) {
    const by = p.registeredAgentId;
    if (!by || by === w.mainAgentId || finishedPr(p) || w.prRoutes?.[p.key]) continue;
    const agents = new Set(w.obligations.filter(o => handedOff(w, o) && (o.workingAgentId === by || o.linked?.some(l => l.agentId === by))).map(o => o.workingAgentId!));
    if (agents.size === 1) out.set(p.key, [...agents][0]!);
  }
  return out;
}

/** The agents a pass has to read for this workspace: its PRs' own, and those with an open repair. */
export const repairAgentIds = (w: Workspace): string[] => [...new Set([...prAgents(w).values(), ...(w.ownerRepairs ?? []).filter(openOwnerRepair).map(r => r.agentId)])];

/** The conditions an agent has now, so the main agent's messages leave them out. */
export const withOwner = (w: Pick<Workspace, "ownerRepairs">): Set<string> => new Set((w.ownerRepairs ?? []).filter(openOwnerRepair).flatMap(r => r.tasks.map(conditionId)));

/**
 * Brings the workspace's owner repairs up to date. `tasks`: everything open now, those an agent has included. `held`:
 * Auto-send is held everywhere (setup). `onQueue`: that repair's message is still on the queue.
 */
export function planOwnerRepairs(w: Workspace, tasks: readonly Task[], agents: RepairAgents, o: { now: number; held: boolean; onQueue: (id: string) => boolean; /** The main agent's message (a batch id) is on the queue: the developer sent it, or Auto-send did. */ mainQueued: (batchId: string) => boolean; id: () => string }): void {
  const at = new Date(o.now).toISOString();
  const openNow = new Set(tasks.map(conditionId));
  const list = w.ownerRepairs ?? [];
  const settle = (r: OwnerRepair) => { r.state = r.tasks.some(t => openNow.has(conditionId(t))) ? "returned" : "done"; r.settledAt = at; };
  for (const r of list) {
    const a = agents[r.agentId];
    // Its message left the queue without a word (a lost queue file): never sent, so the main agent gets it.
    if (r.state === "sending" && !o.onQueue(r.id)) settle(r);
    if (r.state !== "sent" || a === undefined) continue;
    if (a === null) settle(r);
    else if (a.busy) r.activityAt = at;
    else {
      // Judged on a GitHub read newer than its work: the read from before its push still shows what it fixed.
      const since = r.activityAt ?? r.sentAt ?? at, idle = o.now - Date.parse(since);
      const unread = r.tasks.some(t => openNow.has(conditionId(t)) && !readSince(w, t, since));
      if (idle > (unread ? OWNER_READ_MAX_MS : UNACKNOWLEDGED_MS)) settle(r);
    }
  }
  const auto = w.enable_tracking && !w.archived && !w.dormant && w.enable_auto_sends && !w.hold && !o.held;
  const owners = auto ? prAgents(w) : new Map<string, string>();
  const manual = new Set(w.manualTasks ?? []);
  // One try each: a condition any message carried before, to either agent, is the main agent's from then on.
  const tried = new Set([...w.batches.filter(b => b.sentAt).flatMap(b => b.tasks), ...list.filter(r => r.state !== "queued").flatMap(r => r.tasks)].map(conditionId));
  // The main agent is on this PR now: a second agent never joins it.
  const withMain = new Set(w.batches.filter(b => holdsQueue(b) || b.state === "pending" && o.mainQueued(b.id)).flatMap(b => b.tasks.map(t => t.target)));
  const fresh = new Map<string, Task[]>();
  for (const t of tasks) {
    const agentId = isRepair(t) ? owners.get(t.target) : undefined;
    if (!agentId || !agents[agentId] || manual.has(t.key) || tried.has(conditionId(t)) || withMain.has(t.target) || backlogOnly(w, { tasks: [t] })) continue;
    fresh.set(agentId, [...(fresh.get(agentId) ?? []), t]);
  }
  const next = list.filter(r => r.state !== "queued" || fresh.has(r.agentId));
  for (const [agentId, mine] of fresh) {
    const title = agents[agentId]!.title;
    const r = next.find(r => r.state === "queued" && r.agentId === agentId);
    if (r) { r.tasks = mine; r.title = title; }
    else next.push({ id: o.id(), agentId, title, tasks: mine, state: "queued", createdAt: at, sentAt: null, activityAt: null, settledAt: null });
  }
  const settled = next.filter(r => !openOwnerRepair(r)).slice(-OWNER_REPAIRS_KEPT);
  const kept = next.filter(r => openOwnerRepair(r) || settled.includes(r));
  if (kept.length) w.ownerRepairs = kept; else delete w.ownerRepairs;
}

/** The queued repairs that may go now: their settle minute is over, their agent is free and has no other one open. */
export function dueOwnerRepairs(w: Workspace, agents: RepairAgents, now: number, settleMs = SETTLE_MS): OwnerRepair[] {
  const list = w.ownerRepairs ?? [];
  return list.filter(r => r.state === "queued" && agents[r.agentId]?.busy === false && now - Date.parse(r.createdAt) >= settleMs &&
    !list.some(x => x !== r && x.agentId === r.agentId && ["sending", "sent"].includes(x.state)));
}

/** The PR's repair is with its own agent now, for the words that tell another agent so. */
export const repairAgentOf = (w: Pick<Workspace, "ownerRepairs">, prKey: string): { agentId: string; title: string | null } | null =>
  (w.ownerRepairs ?? []).find(r => openOwnerRepair(r) && r.tasks.some(t => t.target.toLowerCase() === prKey.toLowerCase())) ?? null;

/** The message: the task it belongs to, what the PRs need, and what to do when it can't. `lines`: each repair's own line. */
export function ownerRepairMessage(w: Pick<Workspace, "mainAgentId" | "obligations">, r: Pick<OwnerRepair, "agentId">, lines: string): string {
  const task = w.obligations.find(o => handedOff(w, o) && o.workingAgentId === r.agentId);
  return ownerRepairText({ lines, task: task ? task.id.slice(0, 8) : null });
}

/** "2 repairs", the line's count on the Messages card. */
export const ownerRepairItems = (r: Pick<OwnerRepair, "tasks">) => sendItems(r.tasks);
export const openOwnerRepairs = (w: Pick<ListWorkspace, "ownerRepairs">): OwnerRepair[] => (w.ownerRepairs ?? []).filter(openOwnerRepair) as OwnerRepair[];
