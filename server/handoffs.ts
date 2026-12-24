import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { handoffReport, type HandoffEvent, type HandoffOrigin } from "../shared/handoff";
import { cacheAge } from "../shared/cache-age";

/**
 * assistant-hands-big-work-to-a-workspace (docs/ai-roles.md#big-work-goes-to-a-workspace): the workspaces the Assistant
 * handed work to, and where the developer asked for it. When one exists, finishes (declare_done) or asks the developer
 * something, Follow-up tells the Assistant once, with the workspace's name and link, so it can tell the developer
 * where they asked (chat, Telegram, Slack). The ask itself stays the workspace's own Needs-you card: nothing is copied.
 *
 * `handoffs.json` holds only ids, a title, the channel and whose chat it was; nothing runs while it is empty (one read, then memory).
 */

export const HANDOFFS_FILE = "handoffs.json";
/** Kept: the newest this many, none older than this. */
const HANDOFFS_KEPT = 100;
const HANDOFFS_KEEP_MS = 30 * 24 * 3_600_000;

type Handoff = {
  id: string;
  dispatchId: string | null;
  workspaceId: string | null;
  agentId: string | null;
  title: string;
  origin: HandoffOrigin;
  at: number;
  /** What the Assistant was told already: "started", "done:<n>", "ask:<question id>". */
  told: string[];
};
type HandoffsState = { version: 1; handoffs: Handoff[] };

export type HandoffsOptions = {
  directory: string;
  /** Sends the Assistant one message, once per key (the message queue's `enqueueOnce`); `chat`: whose work it is on Telegram, as kept (shared/relay.ts). */
  tell(text: string, key: string, chat: string | null | undefined): Promise<void>;
  /** The workspace's link in the Paseo app, or null when it can't be built (shared/handoff.ts `workspaceLink`). */
  link(workspaceId: string): Promise<string | null>;
  /** The workspace's name as Home shows it. */
  name(workspaceId: string): Promise<string>;
  now?: () => number;
  log?: (line: string) => void;
};

export class Handoffs {
  private state: HandoffsState | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;
  constructor(private readonly o: HandoffsOptions) { this.now = o.now ?? Date.now; }

  /** One change at a time, in order. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /**
   * The Assistant started a handoff: through New's dispatch (`dispatchId`, its workspace comes later through `created`)
   * or directly (`workspaceId`, told at once).
   */
  started(input: { dispatchId?: string; workspaceId?: string; agentId?: string; title: string; origin: HandoffOrigin }): Promise<void> {
    return this.serial(async () => {
      const s = await this.read();
      const h: Handoff = { id: input.dispatchId ?? input.workspaceId ?? `${this.now()}`, dispatchId: input.dispatchId ?? null, workspaceId: input.workspaceId ?? null, agentId: input.agentId ?? null, title: input.title, origin: input.origin, at: this.now(), told: [] };
      s.handoffs = [...s.handoffs.filter(x => x.id !== h.id), h];
      await this.save(s);
      if (h.workspaceId) await this.report(s, h, "started", { kind: "started" });
    });
  }

  /** New's dispatch created the workspace (its afterCreate): a handoff waiting for it learns where it is. */
  created(input: { dispatchId: string; workspaceId: string; agentId: string | null }): Promise<void> {
    return this.serial(async () => {
      const s = await this.read();
      const h = s.handoffs.find(x => x.dispatchId === input.dispatchId);
      if (!h || h.workspaceId) return;
      h.workspaceId = input.workspaceId; h.agentId = input.agentId;
      await this.save(s);
      await this.report(s, h, "started", { kind: "started" });
    });
  }

  /**
   * A handed-over workspace's agent opened questions for the developer (ask_question, needs_you decisions). Those that
   * belong on a line go to the Assistant with the others there instead (server/decision-bundle.ts).
   */
  asked(workspaceId: string | null, questions: readonly { id: string; title: string }[]): Promise<void> {
    if (!workspaceId || !questions.length) return Promise.resolve();
    return this.serial(async () => {
      const s = await this.read();
      const h = s.handoffs.find(x => x.workspaceId === workspaceId);
      if (!h) return;
      for (const q of questions) await this.report(s, h, `ask:${q.id}`, { kind: "asks", question: q.title });
    });
  }

  /** Where the developer asked for a handed-over workspace's work; null when that was in Paseo, or nobody handed it over. */
  originOf(workspaceId: string): Promise<HandoffOrigin> {
    return this.serial(async () => (await this.read()).handoffs.find(x => x.workspaceId === workspaceId)?.origin ?? null);
  }

  /** A handed-over workspace declared Done (and it held: no blockers). Each later Done is told again. */
  done(workspaceId: string | null, summary: string | null): Promise<void> {
    if (!workspaceId) return Promise.resolve();
    return this.serial(async () => {
      const s = await this.read();
      const h = s.handoffs.find(x => x.workspaceId === workspaceId);
      if (!h) return;
      await this.report(s, h, `done:${h.told.filter(t => t.startsWith("done:")).length + 1}`, { kind: "done", summary });
    });
  }

  private async report(s: HandoffsState, h: Handoff, what: string, event: HandoffEvent): Promise<void> {
    if (h.told.includes(what) || !h.workspaceId) return;
    const [name, link] = await Promise.all([this.o.name(h.workspaceId).catch(() => h.title), this.o.link(h.workspaceId).catch(() => null)]);
    await this.o.tell(handoffReport({ name: name || h.title, link, origin: h.origin, event }), `handoff:${h.id}:${what}`, h.origin?.chat);
    h.told.push(what);
    await this.save(s);
  }

  private async read(): Promise<HandoffsState> {
    if (this.state) return this.state;
    try {
      const s = JSON.parse(await readFile(join(this.o.directory, HANDOFFS_FILE), "utf8")) as HandoffsState;
      this.state = s?.version === 1 && Array.isArray(s.handoffs) ? s : { version: 1, handoffs: [] };
    } catch { this.state = { version: 1, handoffs: [] }; }
    return this.state;
  }
  private async save(s: HandoffsState): Promise<void> {
    const now = this.now();
    s.handoffs = s.handoffs.filter(h => cacheAge(now, h.at) < HANDOFFS_KEEP_MS).slice(-HANDOFFS_KEPT);
    await writeFileAtomic(join(this.o.directory, HANDOFFS_FILE), JSON.stringify(s), { mkdir: true });
  }
}
