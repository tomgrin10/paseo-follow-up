import { appendFile, readFile, rename, stat } from "node:fs/promises";
import { writeFileAtomic } from "./atomic-write";
import { join } from "node:path";
import type { MessageQueue, Resolution } from "./message-queue";
import type { QueueItem } from "../shared/queue";
import type { State } from "../shared/model";
import { emptyWakeBook, planWakes, wakeBookSchema, wakesView, type Wake, type WakeBook, type WakeHold, type WakeSettings } from "../shared/task-wakes";
import { movable, taskBacking, type MoverAgent } from "../shared/task-movers";
import { heardOf, planQuiet, quietView, readTurn, type AgentRow, type QuietAnswer, type QuietPlan, type QuietRead, type TimelineEntry } from "../shared/quiet-agents";
import { nothingMovingList, type ListWatch, type NothingMovingEntry } from "../shared/task-nudges";

/** One pass a minute at most: the clocks are minutes long, and the engine ticks far more often. */
export const WAKE_PASS_GAP_MS = 60_000;
/** The log rolls to `.1` past this size, so a long shadow never grows the data folder without bound. */
export const WAKE_LOG_MAX_BYTES = 4 * 1024 * 1024;
/** Timelines read at once for agents that went quiet; the rest wait for the next pass. */
export const QUIET_READS_AT_ONCE = 3;
/** Tries at one agent's timelines, a pass apart, before it is given up on. */
export const QUIET_READ_TRIES = 3;
/** How long a turn start is remembered for a lost-job message still waiting to go. */
const RAN_KEPT_MS = 24 * 3_600_000;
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
  /** Agents that started a turn since the last pass, and the finished and running reads of quiet agents' timelines. */
  private started = new Set<string>();
  private answers = new Map<string, QuietAnswer>();
  private reading = new Set<string>();
  /** Reads that failed, by key: they go after the others, and end after QUIET_READ_TRIES. */
  private failed = new Map<string, number>();
  /** When each agent last started a turn. */
  private ranAt = new Map<string, number>();
  readonly logPath: string;
  constructor(directory: string, private deps: {
    snapshot: () => Promise<State>;
    /** The switch (feature task-wakes); off plans nothing and sends nothing. */
    enabled: () => Promise<boolean>;
    settings: () => Promise<WakeSettings>;
    agent: (agentId: string) => Promise<WakeAgent>;
    /** One list of tasks nothing moves (feature task-nudges): its switch, the open check watches, and a call when a list changed. */
    nudges?: { enabled: () => Promise<boolean>; watches: () => Promise<ListWatch[]>; changed: () => void };
    /** Agents that go quiet (shared/quiet-agents.ts): the directory's agents (null: not read yet), and a loaded agent's timeline, back to `since` (null: its last page). Null for one that isn't loaded: never wake an agent to read it. */
    quiet?: { agents: () => Promise<AgentRow[] | null>; entries: (agentId: string, since: string | null) => Promise<TimelineEntry[] | null> };
    now?: () => number;
  }) {
    this.bookPath = join(directory, WAKE_BOOK);
    this.logPath = join(directory, WAKE_LOG);
  }
  private now(): number { return (this.deps.now ?? Date.now)(); }

  /** Paseo's turn start: a turn can start and end between two passes. */
  turnStarted(agentId: string): void { this.started.add(agentId); this.ranAt.set(agentId, this.now()); }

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
    const plan = planWakes(state.workspaces, await this.loadBook(), settings, now, { clockOnly: !wakesOn });
    const started = this.started;
    this.started = new Set();
    const quiet = wakesOn ? await this.quietPass(plan.book, state, settings, started, now) : null;
    if (!wakesOn) { plan.book.agents = {}; plan.book.jobs = {}; }
    await this.write(plan.book);
    if (listsOn) {
      const watches = await this.deps.nudges!.watches().catch(() => []);
      const lists = new Map<string, NothingMovingEntry[]>();
      for (const w of state.workspaces) { const list = nothingMovingList(w, { book: plan.book, escalateMinutes: settings.escalateMinutes, watches }, now); if (list.length) lists.set(w.id, list); }
      this.setLists(lists);
    } else this.setLists(new Map());
    if (!wakesOn) return;
    const dryRun = settings.dryRun;
    if (quiet) {
      const at = new Date(now).toISOString();
      await this.log([...quiet.wakes.map(w => JSON.stringify({ at, event: "wake", dryRun, kind: w.kind, workspaceId: w.workspaceId, to: w.to, toTitle: w.toTitle, agents: w.agents, text: w.text })), ...quiet.settled.map(s => JSON.stringify({ at, event: "quiet-settled", dryRun, agentId: s.id, why: s.why }))]);
      if (!dryRun) for (const w of quiet.wakes) this.queue?.enqueue({ id: `wake:${w.kind}:${w.workspaceId}:${w.to}:${at}`, kind: "wake", key: w.workspaceId, ref: { workspaceId: w.workspaceId, agentId: w.to, ...(w.agents.length ? { about: w.agents.map(a => a.id).join(",") } : { jobSince: at }) }, messageId: `wake-${w.kind}-${w.to.slice(0, 8)}-${w.workspaceId}-${now.toString(36)}`, text: w.text, priority: "now", state: "queued" });
    }
    if (!plan.wakes.length && !plan.holds.length) return;
    const titles = (workspaceId: string) => state.workspaces.find(w => w.id === workspaceId)?.taskAgents ?? {};
    const lines = [...plan.wakes.map(w => wakeLine(w, dryRun)), ...plan.holds.map(h => holdLine(h, now, dryRun, titles(h.workspaceId)))];
    await this.log(lines);
    if (dryRun || !this.queue) return;
    for (const w of plan.wakes) {
      this.queue.enqueue({ id: `wake:${w.workspaceId}:${w.to}:${w.at}`, kind: "wake", key: w.workspaceId, ref: { workspaceId: w.workspaceId, agentId: w.to, tasks: w.tasks.map(t => t.taskId).join(",") }, messageId: w.messageId, text: w.text, priority: "now", state: "queued" });
    }
  }

  /** The agents that went quiet or lost a job: plans them on the same book, and starts the reads the plan asks for. */
  private async quietPass(book: WakeBook, state: State, settings: WakeSettings, started: ReadonlySet<string>, now: number): Promise<QuietPlan | null> {
    const rows = await this.deps.quiet?.agents().catch(() => null);
    // Not answered yet: the turns seen still count at the next pass.
    if (!rows) { for (const id of started) this.started.add(id); return null; }
    const plan = planQuiet(rows, state.workspaces, book, { stopMs: settings.stopMinutes * 60_000, escalateMs: settings.escalateMinutes * 60_000, perHour: settings.perHour, started, answers: this.answers }, now);
    // An answer the plan used, or whose agent moved on, is done with.
    this.answers.clear();
    // One that failed goes after the others: a few timelines that can't be read never take every place.
    const tries = (r: QuietRead) => this.failed.get(r.key) ?? 0;
    for (const key of this.failed.keys()) if (!plan.reads.some(r => r.key === key)) this.failed.delete(key);
    for (const [id, at] of this.ranAt) if (now - at > RAN_KEPT_MS) this.ranAt.delete(id);
    for (const r of [...plan.reads].sort((a, b) => tries(a) - tries(b))) if (!this.reading.has(r.key) && this.reading.size < QUIET_READS_AT_ONCE) this.read(r);
    return plan;
  }
  /** Reads off the pass (the engine waits for it): the answer lands at the next one. A failed read is asked for again then, QUIET_READ_TRIES times. */
  private read(r: QuietRead): void {
    this.reading.add(r.key);
    void (async () => {
      const own = r.first ? await this.deps.quiet!.entries(r.id, null) : null;
      const endedAt = own?.at(-1)?.timestamp ?? r.since;
      const parent = await this.deps.quiet!.entries(r.parentId, endedAt);
      this.answers.set(r.key, { ...(own ? { turn: readTurn(own.map(e => e.item), r.parentId), endedAt } : {}), heard: !!parent && heardOf(parent, r.id, endedAt) });
    })().catch(() => {
      const tries = (this.failed.get(r.key) ?? 0) + 1;
      this.failed.set(r.key, tries);
      if (tries >= QUIET_READ_TRIES) this.answers.set(r.key, { heard: false, unread: true });
    }).finally(() => this.reading.delete(r.key));
  }
  /** workspace_status `quietAgents` (agent parity). */
  async quiet(workspaceId: string) { const book = await this.loadBook(); return quietView(book, workspaceId, book.mode === "dry-run"); }

  /** Replaces the lists; tells the scope writer only when one changed. */
  private setLists(next: Map<string, NothingMovingEntry[]>): void {
    const same = next.size === this.lists.size && [...next].every(([k, v]) => JSON.stringify(v) === JSON.stringify(this.lists.get(k)));
    this.lists = next;
    if (!same) this.deps.nudges?.changed();
  }
  /** The main agent's nothing-moving list for a workspace (scopes.json, workspace_status), from the last pass. */
  nothingMoving(workspaceId: string): NothingMovingEntry[] { return this.lists.get(workspaceId) ?? []; }

  /** The book, read once from task-wakes.json (an unreadable file starts a fresh one). */
  private async loadBook(): Promise<WakeBook> {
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
    return wakesView(await this.loadBook(), workspaceId, agents);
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
        // The lost job was news while the agent was idle: a turn since then went on without it (running, or over already).
        if (item.state === "queued" && item.ref.jobSince && (["running", "initializing"].includes(agent.status) || (this.ranAt.get(agentId!) ?? 0) >= Date.parse(item.ref.jobSince))) return { cancel: "The agent ran a turn before it went." };
        if (item.state === "queued" && ["running", "initializing"].includes(agent.status)) return { defer: "waits for the agent's turn to end" };
        if (item.state === "queued" && item.ref.about && await this.allBack(item.ref.about.split(","))) return { cancel: "The agents it names are at work again or archived." };
        if (item.state === "queued" && item.ref.tasks && await this.allMoved(item)) return { cancel: "Its tasks moved again or closed before it went." };
        return { target: { workspaceId: workspaceId ?? null, recipients: [agentId!] } };
      },
      project: async () => undefined,
    });
  }

  private async allBack(ids: readonly string[]): Promise<boolean> {
    const rows = await this.deps.quiet?.agents().catch(() => null);
    return !!rows && ids.every(id => { const r = rows.find(x => x.id === id); return !r || r.archived || r.live; });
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
  return JSON.stringify({ at: w.at, event: "wake", dryRun, kind: w.kind, workspaceId: w.workspaceId, to: w.to, toTitle: w.toTitle, tasks: w.tasks.map(t => ({ id: t.taskId, title: t.title, level: t.level, agentId: t.agentId, agentState: t.agentState, stoppedAt: t.stoppedAt, status: t.status, prs: t.prs })), text: w.text });
}
export function holdLine(h: WakeHold, now: number, dryRun: boolean, agents: Readonly<Record<string, { title: string | null }>>): string {
  return JSON.stringify({ at: new Date(now).toISOString(), event: "waits", dryRun, why: h.why, workspaceId: h.workspaceId, taskId: h.taskId, to: h.to, toTitle: h.to ? agents[h.to]?.title ?? null : null });
}
