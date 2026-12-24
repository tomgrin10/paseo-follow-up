import { textAgain, type NewQueueItem, type QueueItem } from "../shared/queue";
import type { Entry } from "../shared/inbox";
import { COMPACT_MAX_MS, compactionResult, failedOn, refusedMessages, REFUSED_NOTICE, RESUME_TEXT, rowOf, SMART_GRACE_MS, smartCompaction, turnShows, type RefusedMessage, type RowEntry } from "../shared/full-conversation";
import { endsOnStoppedPrompt } from "../shared/stopped-prompt";
import { realTimers, stableMessageId, type Timers } from "./delivery";

export type Compacting = NonNullable<Entry["compacting"]>;
export type TurnEnd = { turnId: string | null; outcome: { kind: "completed" } | { kind: "failed"; error: { message: string } } | { kind: "canceled" } };
/** How often a compaction is looked at, only while one runs: Codex reports it as chat rows, with no turn to wait for. */
export const LOOK_MS = 5_000;
/** A compaction that reads completed is looked at once more after this: Codex writes a failed one's error right behind it. */
export const SURE_MS = 1_000;

export type FullConversationsDeps = {
  /** The agents being compacted, from the inbox's saved entries, so a reload picks each up where it was. */
  compacting(): Promise<[agentId: string, c: Compacting][]>;
  held(agentId: string, turnId: string | null, ids: string[]): Promise<void>;
  /** Over: `failed` brings the card back, with why; null: nobody compacted it, so the card asks for the first time. */
  settle(agentId: string, turnId: string | null, failed?: { reason: string | null }): Promise<void>;
  entries(agentId: string): Promise<RowEntry[]>;
  /** Smart Session's compactions.json, as it is now. */
  smart(): Promise<unknown>;
  agent(agentId: string): Promise<{ status: string; turnId: string | null; title: string | null; workspaceId: string | null; archived: boolean } | null>;
  queue: { get(id: string): QueueItem | null; list(filter: { agentId: string }): { items: QueueItem[]; recent: QueueItem[] }; enqueueOnce(handoff: string, item: NewQueueItem): Promise<unknown>; handedOff(prefix: string): string[]; cancel(id: string, reason: string): Promise<unknown>; release(id: string): void };
  now?: () => number; timers?: Timers;
};

/**
 * a-full-conversation-is-compacted-never-retried. Sees one compaction through, and sends again what the full
 * conversation refused: once each, in order, each after the one before. The messages are in the queue's file before
 * /compact leaves, so a reload loses none. Smart Session's own compactions are only watched; it resends for those.
 */
export class FullConversations {
  private timer: unknown = null;
  private looking: Promise<void> | null = null;
  private again = false;
  private unsure = new Map<string, number>();
  private ends = new Map<string, TurnEnd>();
  /** What the last failed try let go, by agent: nobody sent it, and a /compact that works later would hide it in the chat. */
  private unsent = new Map<string, { press: string; compact: string[]; messages: RefusedMessage[] }>();
  private stopped = false;
  constructor(private o: FullConversationsDeps) {}
  private now(): number { return this.o.now?.() ?? Date.now(); }
  private get timers(): Timers { return this.o.timers ?? realTimers; }

  /** Look now (a turn ended, the developer pressed the button, the worker started), then every LOOK_MS while one runs. */
  look(): Promise<void> {
    if (this.looking) { this.again = true; return this.looking; }
    const run = (async () => {
      do { this.again = false; await this.round(); } while (this.again && !this.stopped);
    })().catch(error => console.warn(`[follow-up] couldn't follow a compaction: ${error instanceof Error ? error.message : String(error)}`)).finally(() => { this.looking = null; });
    return this.looking = run;
  }
  stop(): void { this.stopped = true; if (this.timer) this.timers.clear(this.timer); this.timer = null; }

  private async round(): Promise<void> {
    if (this.stopped) return;
    if (this.timer) { this.timers.clear(this.timer); this.timer = null; }
    let left = 0;
    for (const [agentId, c] of await this.o.compacting()) {
      const over = await (c.by === "smart-session" ? this.watchSmart(agentId, c) : c.held === null ? this.begin(agentId, c) : this.watchOwn(agentId, c)).catch(error => {
        // It is tried again, and given up in time like one that never ended: never Compacting... for good.
        console.warn(`[follow-up] couldn't follow a compaction: ${error instanceof Error ? error.message : String(error)}`);
        return this.late(agentId, c, "Follow-up couldn't start it.");
      });
      if (!over) left++;
    }
    if (left && !this.stopped) this.timer = this.timers.set(() => { this.timer = null; void this.look(); }, this.unsure.size ? SURE_MS : LOOK_MS);
  }

  private async watchSmart(agentId: string, c: Compacting): Promise<boolean> {
    const since = Date.parse(c.at), seen = smartCompaction(await this.o.smart().catch(() => null), agentId, since);
    if (seen?.state === "done") { await this.o.settle(agentId, c.turnId); return true; }
    if (seen?.state === "failed") { await this.o.settle(agentId, c.turnId, { reason: seen.reason }); return true; }
    if (this.now() - since < (seen ? COMPACT_MAX_MS : SMART_GRACE_MS)) return false;
    // It leaves a conversation alone that somebody compacted by hand meanwhile.
    const rows = seen ? null : await this.o.entries(agentId).catch(() => null);
    const refused = rows ? rows.findLastIndex(e => !!c.turnId && e.turnId === c.turnId) : -1;
    const own = rows && refused >= 0 ? compactionResult(rows.slice(refused)).state : "none";
    if (own === "running" && this.now() - since < COMPACT_MAX_MS) return false;
    await this.o.settle(agentId, c.turnId, own === "done" ? undefined : { reason: seen ? "Smart Session's compaction didn't finish." : null });
    return true;
  }

  /** The refused messages go into the queue first, held; then /compact. Its ids come from the press, saved with it: repeating it after a reload adds nothing, and a new press sends anew. */
  private async begin(agentId: string, c: Compacting): Promise<boolean> {
    const rows = await this.o.entries(agentId).catch(() => null), agent = await this.o.agent(agentId).catch(() => undefined);
    if (!rows || agent === undefined) return this.late(agentId, c, "Its chat couldn't be read.");
    if (!agent || agent.archived) { await this.o.settle(agentId, c.turnId); return true; }
    // A turn runs: its prompt isn't refused yet, and /compact would go into it. Its end looks again.
    if (running(agent)) return this.late(agentId, c, "The agent stayed busy.");
    const press = pressOf(c), ids: string[] = [], lost = this.unsent.get(agentId);
    // What an earlier try kept: a compaction that worked after that try was given up would hide it from the chat's end.
    const messages = refusedMessages(rows), kept = lost && compactionResult(rows, lost.compact).state === "done" ? lost.messages.filter(m => !messages.some(x => x.id === m.id)) : [];
    await this.queueAgain(agentId, agent.workspaceId, press, [...kept, ...messages], ids);
    // Still queued behind one that was refused again: they follow it, in this try.
    const left = this.o.queue.list({ agentId }).items.filter(i => i.state === "queued" && i.ref.compaction && i.ref.compaction !== press);
    for (const i of left) await this.put(agentId, agent.workspaceId, press, i.id.slice(`resend:${agentId}:${i.ref.compaction}:`.length), i.text, { from: i.from ?? null, by: i.by ?? "developer" }, ids);
    if (!ids.length) await this.put(agentId, agent.workspaceId, press, "resume", RESUME_TEXT, { from: null, by: "developer" }, ids);
    const compact = compactItem(agentId, press);
    await this.o.queue.enqueueOnce(compact, { id: compact, kind: "message", key: keyOf(agentId, agent.workspaceId), ref: { agentId, alone: "1" }, messageId: stableMessageId(compact), text: "/compact", by: "developer", priority: "now", state: "queued" });
    await this.o.held(agentId, c.turnId, ids);
    await this.drop(left.map(i => i.id));
    this.unsent.delete(agentId);
    return false;
  }
  /** Each message in the queue once, held behind the one before; `ids` grows by their items. */
  private async queueAgain(agentId: string, workspaceId: string | null, press: string, messages: readonly RefusedMessage[], ids: string[]): Promise<void> {
    for (const m of messages) await this.put(agentId, workspaceId, press, m.id, textAgain(m.text, m.images), m, ids);
  }
  private async put(agentId: string, workspaceId: string | null, press: string, id: string, text: string, m: Pick<RefusedMessage, "from" | "by">, ids: string[]): Promise<void> {
    const item = `resend:${agentId}:${press}:${id}`.slice(0, 400);
    if (ids.includes(item)) return;
    await this.o.queue.enqueueOnce(item, { id: item, kind: "message", key: keyOf(agentId, workspaceId), ref: { agentId, alone: "1", compaction: press, ...(ids.length ? { after: ids.at(-1)! } : {}) },
      messageId: stableMessageId(item), text, by: m.by, ...(m.from ? { from: m.from } : {}), priority: "now", state: "queued" });
    ids.push(item);
  }

  /**
   * Decided only by this press's own /compact, found in the chat by the ids it went under: an earlier one says nothing
   * about it, and until the chat shows it, it is still on its way. Its turn's end settles what its rows leave open.
   */
  private async watchOwn(agentId: string, c: Compacting): Promise<boolean> {
    const own = this.ownIds(agentId, pressOf(c)), end = this.ends.get(agentId);
    this.ends.delete(agentId);
    const sent = this.o.queue.get(compactItem(agentId, pressOf(c)));
    if (sent && (sent.state === "failed" || sent.state === "cancelled")) return this.fail(agentId, c, sent.reason ?? "The agent couldn't be reached.");
    const rows = await this.o.entries(agentId).catch(() => null);
    if (!rows) return this.late(agentId, c, "Its chat couldn't be read.");
    const result = compactionResult(rows, own), at = rowOf(rows, own);
    if (result.state === "none") return this.late(agentId, c, "It didn't start.");
    if (result.state === "failed") return this.fail(agentId, c, result.reason);
    const over = end?.turnId && rows[at]?.turnId === end.turnId ? end.outcome : null;
    if (over?.kind === "failed") return this.fail(agentId, c, over.error.message);
    if (over?.kind === "canceled" && result.state !== "done") return this.fail(agentId, c, "It was stopped.");
    // Its turn completed with no word of a failure: there is room, whether or not the chat has a row for it.
    if (!over && result.state !== "done") { this.unsure.delete(agentId); return this.late(agentId, c, "It didn't finish."); }
    if (!over && result.state === "done" && !result.sure) {
      const seen = this.unsure.get(agentId) ?? this.now();
      this.unsure.set(agentId, seen);
      if (this.now() - seen < SURE_MS) return false;
    }
    this.unsure.delete(agentId);
    // Refused after the press and before the /compact ran: they go too.
    const ids = [...c.held ?? []], more = refusedMessages(rows.slice(0, at)).filter(m => !ids.some(i => i.endsWith(`:${m.id}`)));
    if (more.length) await this.queueAgain(agentId, (await this.o.agent(agentId).catch(() => null))?.workspaceId ?? null, pressOf(c), more, ids);
    await this.o.settle(agentId, c.turnId);
    this.next(agentId);
    return true;
  }
  /** The ids one press's /compact went out under. */
  private ownIds(agentId: string, press: string): string[] {
    const id = compactItem(agentId, press);
    return [...new Set([stableMessageId(id), ...this.o.queue.get(id)?.sentIds ?? []])];
  }
  /** A turn ended: the compaction's own, or one a message sent again waits for. */
  async turnEnded(agentId: string, end?: TurnEnd): Promise<void> {
    // An error about an earlier, stopped message ends nothing here: the chat's rows say what came of the compaction.
    if (end && !endsOnStoppedPrompt(end.outcome)) this.ends.set(agentId, end);
    await this.look();
    this.ends.delete(agentId);
    await this.foundLater(agentId, end);
    this.next(agentId);
  }
  /** A /compact given up on that worked after all: what it was for still goes, for nobody else would send it. */
  private async foundLater(agentId: string, end?: TurnEnd): Promise<void> {
    const lost = this.unsent.get(agentId);
    if (!lost || (await this.o.compacting()).some(([id]) => id === agentId)) return;
    const rows = await this.o.entries(agentId).catch(() => null);
    if (!rows) return;
    if (compactionResult(rows, lost.compact).state === "done") {
      this.unsent.delete(agentId);
      await this.queueAgain(agentId, (await this.o.agent(agentId).catch(() => null))?.workspaceId ?? null, `${lost.press}+late`, lost.messages, []);
    } else if (end?.outcome.kind === "completed") this.unsent.delete(agentId); // The agent moved on some other way.
  }
  /** The agent's oldest message sent again is due; `waits` still holds it while something is in its way. */
  private next(agentId: string): void {
    const item = this.o.queue.list({ agentId }).items.find(i => i.ref.compaction);
    if (item) this.o.queue.release(item.id);
  }
  private async late(agentId: string, c: Compacting, reason: string): Promise<boolean> {
    return this.now() - Date.parse(c.at) >= COMPACT_MAX_MS ? this.fail(agentId, c, reason) : false;
  }
  private async fail(agentId: string, c: Compacting, reason: string): Promise<true> {
    this.unsure.delete(agentId);
    const press = pressOf(c), held = (c.held ?? []).flatMap(id => { const i = this.o.queue.get(id); return i?.state === "queued" ? [i] : []; });
    const messages = held.filter(i => i.text !== RESUME_TEXT).map(i => ({ id: i.id.slice(`resend:${agentId}:${press}:`.length), text: i.text, from: i.from ?? null, by: i.by ?? "developer", images: 0 }));
    this.unsent.set(agentId, { press, compact: this.ownIds(agentId, press), messages });
    // Its /compact too, if it hasn't gone: it would run after the messages it was for were let go.
    await this.drop([...held.map(i => i.id), compactItem(agentId, press)]);
    await this.o.settle(agentId, c.turnId, { reason });
    return true;
  }
  /** Not sent now; they are still in the agent's chat, and the card's next try finds them there again. */
  async drop(ids: readonly string[]): Promise<void> {
    for (const id of ids) if (["queued", "uncertain"].includes(this.o.queue.get(id)?.state ?? "")) await this.o.queue.cancel(id, "The conversation couldn't be compacted.").catch(() => undefined);
  }

  /**
   * Why a message sent again still waits: its compaction, the message before it (until the chat shows it), or a turn that shows nothing yet, whose
   * prompt a second message could replace. Null: it goes.
   */
  async waits(item: Pick<QueueItem, "ref">): Promise<string | null> {
    const { agentId, compaction, after } = item.ref;
    if (!agentId || !compaction) return null;
    if ((await this.o.compacting()).some(([id]) => id === agentId)) return "waiting for the conversation to be compacted";
    const before = after ? this.o.queue.get(after) : null;
    if (before && ["queued", "sending", "uncertain"].includes(before.state)) return "waiting for the message before it";
    const agent = await this.o.agent(agentId), rows = await this.o.entries(agentId), busy = !!agent && running(agent);
    // Paseo holds another agent's message until the running turn ends, and would start one of the developer's first.
    if (before?.state === "sent" && rowOf(rows, before.sentIds) < 0 && (busy || this.now() - Date.parse(before.settledAt ?? before.createdAt) < SHOWN_MS)) return "waiting for the message before it";
    // It failed again: its error stays the agent's card, and this one goes once a turn worked.
    if (before && failedOn(rows, before.sentIds)) return "the message before it failed";
    if (busy && !turnShows(rows, agent.turnId)) return "the agent's turn is still starting";
    return null;
  }
  /**
   * The /compact messages Follow-up sent this agent in the last day, by the ids Paseo has them under: Smart Session
   * (follow.full-conversation) leaves the messages after one of these to Follow-up. Each is on disk before it goes.
   */
  compactIds(agentId: string): string[] {
    const since = this.now() - DAY_MS, { items, recent } = this.o.queue.list({ agentId });
    return [...new Set(this.o.queue.handedOff(`compact:${agentId}:`).filter(k => Date.parse(k.slice(k.lastIndexOf("@") + 1)) >= since)
      .flatMap(k => [stableMessageId(k), ...[...items, ...recent].filter(i => i.id === k).flatMap(i => i.sentIds)]))];
  }
  /** One went: the next is due. */
  sent(items: readonly QueueItem[]): void { for (const i of items) if (i.ref.compaction) this.next(i.ref.agentId!); }

  /**
   * a-refused-message-is-told: each agent whose message a failed turn refused hears it, once ever per message, with the
   * reason and whether it is sent again. The developer sees the card; a schedule, a hook and Follow-up's own batch have
   * nobody waiting.
   */
  async tell(agentId: string, reason: string, next: "again" | "person" | "check"): Promise<void> {
    const [rows, agent] = [await this.o.entries(agentId), await this.o.agent(agentId).catch(() => null)];
    // The next turn may have started already: its prompt is being read, not refused.
    const live = agent && running(agent) ? agent.turnId : null;
    const refused = refusedMessages(live ? rows.filter(e => e.turnId !== live) : rows).filter(m => m.from && m.from !== agentId);
    const title = agent?.title ?? null;
    for (const m of refused) {
      const to = await this.o.agent(m.from!).catch(() => null);
      if (!to || to.archived) continue;
      const id = `refused:${agentId}:${m.id}`.slice(0, 400);
      await this.o.queue.enqueueOnce(id, { id, kind: "message", key: to.workspaceId ?? `agent:${m.from}`, ref: { agentId: m.from! }, messageId: stableMessageId(id),
        text: REFUSED_NOTICE({ title, reason: reason.replace(/\s+/g, " ").trim().slice(0, 300), text: m.text, next }), priority: "now", state: "queued" });
    }
  }
}
/** A message Paseo took that an idle agent's chat still lacks after this was lost there: the next ones go. */
const SHOWN_MS = 60_000;
const DAY_MS = 86_400_000;
const running = (a: { status: string }) => a.status === "running" || a.status === "initializing";
const pressOf = (c: Compacting) => `${c.card ?? c.turnId ?? "-"}@${c.at}`;
const keyOf = (agentId: string, workspaceId: string | null) => workspaceId ?? `agent:${agentId}`;
const compactItem = (agentId: string, press: string) => `compact:${agentId}:${press}`.slice(0, 400);
