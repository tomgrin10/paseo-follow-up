import { appendFile, readFile, rename, stat } from "node:fs/promises";
import { writeFileAtomic } from "./atomic-write";
import { join } from "node:path";
import type { MessageQueue, Resolution } from "./message-queue";
import type { QueueItem } from "../shared/queue";
import type { State } from "../shared/model";
import { emptyWakeBook, planWakes, wakeBookSchema, wakesView, type Wake, type WakeBook, type WakeHold, type WakeSettings } from "../shared/task-wakes";
import { movable, taskBacking, type MoverAgent } from "../shared/task-movers";
import { nothingMovingList, type ListWatch, type NothingMovingEntry } from "../shared/task-nudges";

/** One pass a minute at most: the clocks are minutes long, and the engine ticks far more often. */
export const WAKE_PASS_GAP_MS = 60_000;
/** The log rolls to `.1` past this size, so a long shadow never grows the data folder without bound. */
export const WAKE_LOG_MAX_BYTES = 4 * 1024 * 1024;
export const WAKE_LOG = "task-wakes.jsonl";
export const WAKE_BOOK = "task-wakes.json";
/** What the channel needs to know about the agent when the wake goes: nothing here loads it. */
export type WakeAgent = { status: string; archived: boolean } | null;

/**
 * The worker's side of a stopped task waking its owner (shared/task-wakes.ts has the rule). After each engine pass
 * (at most once a minute) it plans the wakes over every tracked workspace, keeps the book in `task-wakes.json`, and
 * appends every wake and every first reason a due wake waits to `task-wakes.jsonl`. While dry run is on (it ships on)
 * that log is all that happens: nothing is sent. Off, each wake is one `wake` queue message
 * (a-message-is-saved-before-sent-and-arrives-once): it waits for a running turn to end, never goes to an archived
 * agent, and is dropped when every task it names moves again or closed before it went.
 */
export class TaskWakes {
  private queue: MessageQueue | null = null;
  private book: WakeBook | null = null;
  private saved = "";
  private readonly bookPath: string;
  private lastPass = -Infinity;
  private running: Promise<void> | null = null;
  /** The main agents' nothing-moving lists by workspace, from the last pass (One list of tasks nothing moves). */
  private lists = new Map<string, NothingMovingEntry[]>();
  readonly logPath: string;
  constructor(directory: string, private deps: {
    snapshot: () => Promise<State>;
    /** The switch (feature task-wakes); off plans nothing and sends nothing. */
    enabled: () => Promise<boolean>;
    settings: () => Promise<WakeSettings>;
    agent: (agentId: string) => Promise<WakeAgent>;
    /** One list of tasks nothing moves (feature task-nudges): its switch, the open check watches, and a call when a list changed. */
    nudges?: { enabled: () => Promise<boolean>; watches: () => Promise<ListWatch[]>; changed: () => void };
    now?: () => number;
  }) {
    this.bookPath = join(directory, WAKE_BOOK);
    this.logPath = join(directory, WAKE_LOG);
  }
  private now(): number { return (this.deps.now ?? Date.now)(); }

  /** After an engine pass. Never throws; a pass already running is not started twice. */
  evaluate(): Promise<void> {
    const now = this.now();
    if (this.running || now - this.lastPass < WAKE_PASS_GAP_MS) return this.running ?? Promise.resolve();
    this.lastPass = now;
    this.running = this.pass(now).catch(error => console.warn(`[follow-up] couldn't plan the task wakes: ${error instanceof Error ? error.message : String(error)}`)).finally(() => { this.running = null; });
    return this.running;
  }

  private async pass(now: number): Promise<void> {
    const wakesOn = await this.deps.enabled().catch(() => true);
    const listsOn = this.deps.nudges ? await this.deps.nudges.enabled().catch(() => true) : false;
    if (!wakesOn && !listsOn) { this.setLists(new Map()); return; }
    const settings = await this.deps.settings();
    const state = await this.deps.snapshot();
    // With the wakes off, the pass keeps only each task's stop clock, which the list reads.
    const plan = planWakes(state.workspaces, await this.read(), settings, now, { clockOnly: !wakesOn });
    await this.write(plan.book);
    if (listsOn) {
      const watches = await this.deps.nudges!.watches().catch(() => []);
      const lists = new Map<string, NothingMovingEntry[]>();
      for (const w of state.workspaces) { const list = nothingMovingList(w, { book: plan.book, escalateMinutes: settings.escalateMinutes, watches }, now); if (list.length) lists.set(w.id, list); }
      this.setLists(lists);
    } else this.setLists(new Map());
    if (!wakesOn) return;
    const dryRun = settings.dryRun;
    if (!plan.wakes.length && !plan.holds.length) return;
    const titles = (workspaceId: string) => state.workspaces.find(w => w.id === workspaceId)?.taskAgents ?? {};
    const lines = [...plan.wakes.map(w => wakeLine(w, dryRun)), ...plan.holds.map(h => holdLine(h, now, dryRun, titles(h.workspaceId)))];
    await this.log(lines);
    if (dryRun || !this.queue) return;
    for (const w of plan.wakes) {
      this.queue.enqueue({ id: `wake:${w.workspaceId}:${w.to}:${w.at}`, kind: "wake", key: w.workspaceId, ref: { workspaceId: w.workspaceId, agentId: w.to, tasks: w.tasks.map(t => t.taskId).join(",") }, messageId: w.messageId, text: w.text, priority: "now", state: "queued" });
    }
  }

  /** Replaces the lists; tells the scope writer only when one changed. */
  private setLists(next: Map<string, NothingMovingEntry[]>): void {
    const same = next.size === this.lists.size && [...next].every(([k, v]) => JSON.stringify(v) === JSON.stringify(this.lists.get(k)));
    this.lists = next;
    if (!same) this.deps.nudges?.changed();
  }
  /** The main agent's nothing-moving list for a workspace (scopes.json, workspace_status), from the last pass. */
  nothingMoving(workspaceId: string): NothingMovingEntry[] { return this.lists.get(workspaceId) ?? []; }

  /** The book, read once from task-wakes.json (an unreadable file starts a fresh one). */
  private async read(): Promise<WakeBook> {
    if (this.book) return this.book;
    let book: WakeBook;
    try { book = wakeBookSchema.parse(JSON.parse(await readFile(this.bookPath, "utf8"))); this.saved = JSON.stringify(book); }
    catch { book = emptyWakeBook(); }
    return this.book = book;
  }
  /** Written atomically, only when it changed. */
  private async write(book: WakeBook): Promise<void> {
    this.book = book;
    const text = JSON.stringify(book);
    if (text === this.saved) return;
    await writeFileAtomic(this.bookPath, text, { mode: 0o600 });
    this.saved = text;
  }

  private async log(lines: readonly string[]): Promise<void> {
    if (!lines.length) return;
    const size = await stat(this.logPath).then(s => s.size, () => 0);
    if (size > WAKE_LOG_MAX_BYTES) await rename(this.logPath, `${this.logPath}.1`).catch(() => undefined);
    await appendFile(this.logPath, lines.map(l => `${l}\n`).join(""), { mode: 0o600 }).catch(() => undefined);
  }

  /** workspace_status `wakes` (agent parity): this workspace's open wake records. */
  async view(workspaceId: string, agents: Readonly<Record<string, MoverAgent>> | undefined) {
    return wakesView(await this.read(), workspaceId, agents);
  }

  /** The queue's `wake` channel: the agent resolved when it goes; archived cancels; a running turn ends first. */
  attachQueue(queue: MessageQueue): void {
    this.queue = queue;
    queue.register("wake", {
      resolve: async (item): Promise<Resolution> => {
        const { workspaceId, agentId } = item.ref;
        let agent: WakeAgent;
        try { agent = await this.deps.agent(agentId!); }
        catch { return { defer: "Paseo unreachable" }; }
        // a-wake-never-reaches-an-archived-or-held-agent, at send time too.
        if (!agent || agent.archived) return { cancel: "The agent was archived, so the wake wasn't sent." };
        if (item.state === "queued" && ["running", "initializing"].includes(agent.status)) return { defer: "waits for the agent's turn to end" };
        if (item.state === "queued" && await this.allMoved(item)) return { cancel: "Its tasks moved again or closed before it went." };
        return { target: { workspaceId: workspaceId ?? null, recipients: [agentId!] } };
      },
      project: async () => undefined,
    });
  }

  /** Whether every task the wake names is closed or has something moving it now. */
  private async allMoved(item: QueueItem): Promise<boolean> {
    const w = (await this.deps.snapshot()).workspaces.find(x => x.id === item.ref.workspaceId);
    if (!w || w.archived || !w.taskAgents) return true;
    const ids = (item.ref.tasks ?? "").split(",").filter(Boolean);
    const now = this.now();
    return ids.every(id => {
      const o = w.obligations.find(x => x.id === id);
      return !o || !movable(o) || !taskBacking(o as never, w as never, w.taskAgents as Readonly<Record<string, MoverAgent>>, now).stopped;
    });
  }
}

/** One log line per wake: whom, which tasks, the words. Read for the 24 h shadow. */
export function wakeLine(w: Wake, dryRun: boolean): string {
  return JSON.stringify({ at: w.at, event: "wake", dryRun, kind: w.kind, workspaceId: w.workspaceId, to: w.to, toTitle: w.toTitle, tasks: w.tasks.map(t => ({ id: t.taskId, title: t.title, level: t.level, agentId: t.agentId, agentState: t.agentState, stoppedAt: t.stoppedAt })), text: w.text });
}
export function holdLine(h: WakeHold, now: number, dryRun: boolean, agents: Readonly<Record<string, { title: string | null }>>): string {
  return JSON.stringify({ at: new Date(now).toISOString(), event: "waits", dryRun, why: h.why, workspaceId: h.workspaceId, taskId: h.taskId, to: h.to, toTitle: h.to ? agents[h.to]?.title ?? null : null });
}
