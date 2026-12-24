import { closedTaskReason, finishedTask } from "../shared/finished";
import type { MessageQueue, Resolution } from "./message-queue";
import type { QueueItem } from "../shared/queue";
import type { State, Workspace } from "../shared/model";
import { followUpObligations } from "../shared/follow-up";
import { scheduledText, type WorkerRunning } from "../shared/task-trigger";
import { pendingAt } from "../shared/task-due";
import { cacheAge } from "../shared/cache-age";

const RUNNING = ["running", "initializing"];
/** What the channel needs to know about the agent when the message goes: nothing here loads it. */
export type ScheduledAgent = { status: string; archived: boolean; workspaceId: string | null; parentAgentId?: string | null } | null;
/** How far up an owner's parents a time trigger looks for one that isn't archived, before the main agent. */
const OWNER_DEPTH = 6;
/** How long a reminder counts as starting its agent on a constrained machine before the agent's own status says so. */
export const STARTING_MS = 30_000;
/** Why a queued reminder waits while the governor holds background work. */
export const NO_ROOM = "waits for the machine to have room";
export const scheduledItemId = (workspaceId: string, obligationId: string, at: string) => `scheduled:${workspaceId}:${obligationId}:${at}`;
/** Why a time trigger didn't go out, as the task row says it ("Not sent · the agent was archived"). */
export const NOT_SENT = { archived: "the agent was archived", workspace: "the workspace was archived", none: "the workspace has no main agent" } as const;

/**
 * Scheduled tasks (a-scheduled-task-arrives-once-at-its-time): a task whose trigger is a time goes to its owner (its
 * `workingAgentId`, with Parked work names its wake on) or else its main agent once, at that time, whether Auto-send is on or not: someone named the time (the developer in the sheet, or the agent
 * for its own check-back). `evaluate` runs after each engine pass, whose untouched-pass skip already ends at the
 * earliest due time (engine nextDue), so it fires within a tick and never before. A due trigger is saved as one
 * `scheduled` queue message first (a-message-is-saved-before-sent-and-arrives-once) and then marked `queuedAt` on the
 * task, so a crash between the two re-enqueues the same id, which the queue returns as it is. An archived workspace, an archived agent or a gone
 * agent gets nothing, and the task row says why (`notSent`); a worker down at the time fires once, late, on its first
 * pass, and the message names the reason only when it accounts for the delay (lateReason). The channel resolves the agent when it goes, waits for a running turn to end, and sends even
 * when Paseo unloaded the agent (status `closed`), except on a constrained machine (`mayStart`): it asked for this message, as with wait_for_checks (the one exception to invariant 1).
 */
export class ScheduledTasks {
  private queue: MessageQueue | null = null;
  /** The agent a constrained machine is starting, and the reminders it gets: another agent's wait until its turn is over. */
  private starting: { agentId: string; ids: string[]; at: number } | null = null;
  /** Fired triggers (tests). */
  readonly fired: { workspaceId: string; obligationId: string; at: string; sent: boolean; why: string }[] = [];
  constructor(private deps: {
    snapshot: () => Promise<State>;
    mutateWorkspace: (id: string, work: (w: Workspace) => void) => Promise<unknown>;
    agent: (agentId: string) => Promise<ScheduledAgent>;
    /**
     * parked-names-its-wake (Parked work names its wake, gate parked-wakes:owner): a time trigger goes to the task's
     * owner (`workingAgentId`, else its nearest parent that isn't archived), the main agent only when it has none.
     * Unset or unreadable: the main agent, as before.
     */
    toOwner?: () => Promise<boolean>;
    /** Why a message is late (lateReason): this worker's start and the governor's holds. Unset: it gives no reason. */
    running?: () => WorkerRunning;
    /** The governor's hold on background work; null when there is none. */
    hold?: () => "constrained" | "critical" | null;
    /**
     * Whether Paseo has the agent loaded right now, without loading it: asked of Paseo itself, since a row listed
     * as running can be a failed turn or a deleted agent. What it learns shows in `agent` afterwards. Asked only during a hold, for a due reminder.
     */
    loaded?: (agentId: string) => Promise<boolean>;
    now?: () => number;
  }) {}
  private now(): number { return (this.deps.now ?? Date.now)(); }

  /**
   * Whether a reminder may start its agent while the governor holds background work: never at critical; at constrained
   * only an agent Paseo already has loaded (reopening one takes the memory the hold protects), and one at a time. An
   * agent mid-turn starts nothing yet, so queueing for it takes no place; another reminder for the agent being started
   * goes with the first, so both take one turn. Asked before a reminder is queued and again
   * when it goes: the machine or the agent may have changed while it waited for a turn.
   */
  private async mayStart(id: string, agentId: string, running: boolean): Promise<boolean> {
    const hold = this.deps.hold?.() ?? null;
    if (!hold) { this.starting = null; return true; }
    if (hold === "critical") return false;
    if (running) return true;
    if (!await (this.deps.loaded?.(agentId) ?? Promise.resolve(false)).catch(() => false)) return false;
    const before = this.starting;
    const taken = !!before && await this.stillStarting(before);
    if (taken && before.agentId !== agentId) return false;
    // Another agent's reminder took the place while this one was reading.
    const now = this.starting;
    if (now && now !== before && now.agentId !== agentId) return false;
    const together = now && now.agentId === agentId && (taken || now !== before) ? now.ids.filter(x => x !== id) : [];
    this.starting = { agentId, ids: [...together, id], at: this.now() };
    return true;
  }
  private async stillStarting(s: { agentId: string; ids: string[]; at: number }): Promise<boolean> {
    if (cacheAge(this.now(), s.at) < STARTING_MS || s.ids.some(id => this.queue?.get(id)?.state === "sending")) return true;
    const running = async () => RUNNING.includes((await this.deps.agent(s.agentId))?.status ?? "");
    // An agent the directory no longer has (archived during the hold) has no turn to wait for.
    if (!await running().catch(() => false)) return false;
    // Listed as running: a failed turn, or an agent gone since, reads so until Paseo is asked again. A Paseo that doesn't
    // answer keeps the place.
    try { if (!await this.deps.loaded?.(s.agentId)) return false; } catch { return true; }
    return running().catch(() => false);
  }
  /** A queued reminder that found its agent mid-turn gives up its place; one already sent to that agent keeps it. */
  private leave(id: string): void {
    const s = this.starting;
    if (!s?.ids.includes(id)) return;
    const ids = s.ids.filter(x => x !== id);
    this.starting = ids.length ? { ...s, ids } : null;
  }

  /**
   * After an engine pass, or instead of one the governor holds: every due time trigger in those workspaces (all when
   * `ids` is absent).
   */
  async evaluate(ids?: ReadonlySet<string>): Promise<void> {
    if (this.deps.hold?.() === "critical") return;
    const state = await this.deps.snapshot();
    const now = this.now();
    for (const w of state.workspaces) {
      if (ids && !ids.has(w.id) || !w.enable_tracking) continue;
      const due = followUpObligations(w).filter(o => o.enable_follow_up && !finishedTask(o) && pendingAt(o.trigger) && Date.parse(o.trigger!.at!) <= now);
      for (const o of due) await this.fire(w, o.id, o.trigger!.at!, now);
    }
  }

  private async fire(w: Workspace, obligationId: string, at: string, now: number): Promise<void> {
    const o = w.obligations.find(x => x.id === obligationId)!;
    const owner = w.archived ? null : await this.owner(w, o);
    // Unknown (Paseo unreachable): try on the next pass; never a guess either way.
    if (owner === undefined) return;
    const to = owner ?? w.mainAgentId;
    const id = scheduledItemId(w.id, o.id, at);
    const agent = w.archived || owner ? null : await this.deps.agent(w.mainAgentId).catch(() => undefined);
    if (agent === undefined) return;
    const why = w.archived ? NOT_SENT.workspace : owner ? null : !w.mainAgentId ? NOT_SENT.none : !agent || agent.archived ? NOT_SENT.archived : null;
    if (!why && this.queue && this.deps.hold?.()) {
      const status = agent?.status ?? (await this.deps.agent(to).catch(() => null))?.status ?? "";
      // Not now: nothing is queued or written, and the next pass asks again.
      if (!await this.mayStart(id, to, RUNNING.includes(status))) return;
    }
    if (!why && this.queue) {
      this.queue.enqueue({ id, kind: "scheduled", key: w.id, ref: { workspaceId: w.id, obligationId: o.id, agentId: to, at },
        messageId: `scheduled-${o.id}-${Date.parse(at).toString(36)}`, text: scheduledText(o, at, now, this.deps.running?.() ?? null), priority: "now", state: "queued" });
    }
    if (!why && !this.queue) return;
    await this.mark(w.id, o.id, at, t => { if (why) t.notSent = why; else t.queuedAt = new Date(now).toISOString(); });
    this.fired.push({ workspaceId: w.id, obligationId: o.id, at, sent: !why, why: why ?? "queued" });
  }

  /**
   * parked-names-its-wake: the agent a time trigger goes to, other than the main agent: the task's owner, or its nearest
   * parent that isn't archived (an owner that finished and was archived hands it up). Null: the main agent (the switch
   * is off, the task has no owner, or the chain ends). Undefined: Paseo couldn't be read; the next pass tries again.
   */
  private async owner(w: Workspace, o: Workspace["obligations"][number]): Promise<string | null | undefined> {
    if (!o.workingAgentId || o.workingAgentId === w.mainAgentId) return null;
    try { if (!(await this.deps.toOwner?.() ?? false)) return null; } catch { return null; }
    let id: string | null | undefined = o.workingAgentId;
    for (let depth = 0; id && id !== w.mainAgentId && depth < OWNER_DEPTH; depth++) {
      let a: ScheduledAgent;
      try { a = await this.deps.agent(id); } catch { return undefined; }
      if (a && !a.archived) return id;
      id = a?.parentAgentId ?? w.taskAgents?.[id]?.parentAgentId ?? null;
    }
    return null;
  }

  /** Writes onto the task's trigger only while it is still the same time (an edit since wins). */
  private async mark(workspaceId: string, obligationId: string, at: string, edit: (t: NonNullable<Workspace["obligations"][number]["trigger"]>) => void): Promise<void> {
    await this.deps.mutateWorkspace(workspaceId, w => {
      const o = w.obligations.find(x => x.id === obligationId);
      // A task moved with its workspace says where it went, never why it didn't go out here.
      if (o?.trigger?.event === "at" && o.trigger.at === at && !o.movedTo) edit(o.trigger);
    }).catch(error => console.warn(`[follow-up] couldn't record a scheduled task: ${error instanceof Error ? error.message : String(error)}`));
  }

  /** The queue's `scheduled` channel: the task's owner or the main agent (parked-names-its-wake), resolved when it goes; Paseo reopens unloaded agents; archived targets cancel. */
  attachQueue(queue: MessageQueue): void {
    this.queue = queue;
    queue.register("scheduled", {
      resolve: async (item): Promise<Resolution> => {
        const w = (await this.deps.snapshot()).workspaces.find(w => w.id === item.ref.workspaceId);
        if (!w || w.archived) return { cancel: NOT_SENT.workspace };
        let to = item.ref.agentId!;
        let agent: ScheduledAgent;
        try { agent = await this.deps.agent(to); }
        catch { return { defer: "Paseo unreachable" }; }
        // An owner archived since it was queued (parked-names-its-wake): the main agent takes it; the main agent's own cancels.
        if ((!agent || agent.archived) && to !== w.mainAgentId && w.mainAgentId && item.state === "queued") {
          to = w.mainAgentId;
          try { agent = await this.deps.agent(to); }
          catch { return { defer: "Paseo unreachable" }; }
        }
        if (!agent || agent.archived) return { cancel: NOT_SENT.archived };
        // a-wake-never-reaches-an-archived-or-held-agent: an agent inside a Session Guard hold gets it once the hold ends.
        if (item.state === "queued" && w.taskAgents?.[to]?.paused) return { defer: "waits for the Session Guard hold to end" };
        if (item.state === "queued" && RUNNING.includes(agent.status)) {
          this.leave(item.id);
          return { defer: "waits for the agent's turn to end" };
        }
        if (item.state === "queued" && !await this.mayStart(item.id, to, false)) return { defer: NO_ROOM };
        // Read the task after the last wait: one marked Not needed or done meanwhile never goes (invariant 349).
        if (item.state === "queued" && item.ref.obligationId) {
          const fresh = (await this.deps.snapshot()).workspaces.find(x => x.id === item.ref.workspaceId);
          if (!fresh || fresh.archived) return { cancel: NOT_SENT.workspace };
          const closed = closedTaskReason(fresh, item.ref.obligationId);
          if (closed) return { cancel: closed };
        }
        return { target: { workspaceId: agent.workspaceId, recipients: [to] } };
      },
      // Invariant 349 on a resend: a time trigger confirmed absent goes again only while its task is open.
      beforeResend: async (item: QueueItem) => {
        if (!item.ref.obligationId) return null;
        const w = (await this.deps.snapshot()).workspaces.find(x => x.id === item.ref.workspaceId);
        if (!w || w.archived) return NOT_SENT.workspace;
        return closedTaskReason(w, item.ref.obligationId);
      },
      // The task row mirrors the message: Sent once it left, Not sent (and why) if it was cancelled.
      project: async (item: QueueItem) => {
        const { workspaceId, obligationId, at } = item.ref;
        if (!workspaceId || !obligationId || !at) return;
        if (item.state === "sent") await this.mark(workspaceId, obligationId, at, t => { t.sentAt = item.envelope?.at ?? new Date(this.now()).toISOString(); });
        else if (item.state === "cancelled") await this.mark(workspaceId, obligationId, at, t => { t.notSent = (item.reason ?? "it was cancelled").slice(0, 200); });
      },
    });
  }
}
