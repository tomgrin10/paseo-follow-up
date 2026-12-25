import { envelopeText, QUEUE_TEXT_MAX, textAgain, type QueueItem, type NewQueueItem } from "../shared/queue";
import { endsOnStoppedPrompt } from "../shared/stopped-prompt";
import { hasMessage, stoppedTurn, type TurnEntry } from "../shared/turn-rows";
import { isTurnEndItem } from "./turn-end";

/** How soon after a turn is canceled the next one starts when it took its place. Later, somebody stopped the first one. */
export const REPLACED_MS = 5_000;
/** How long before a turn's start Follow-up's own send can be the one that started it. */
const OWN_SEND_MS = 15_000;
/** Canceled turns kept per agent until one ends normally. */
const CANCELED_MAX = 5;
/** What the developer can send again. Repairs and turn-end checks are Follow-up's own and come back by themselves. */
const RESENDABLE: readonly string[] = ["answer", "brief", "message", "scheduled"];

type Canceled = { turnId: string; startedAt: number; endedAt: number; replaced: boolean };
type OwnSend = { items: Pick<QueueItem, "id" | "kind" | "text" | "by" | "from" | "images">[]; messageId: string | null; at: number };
type AgentState = { turn: { id: string; at: number } | null; canceled: Canceled[]; own: OwnSend | null };

/**
 * a-stopped-prompt-is-not-a-failed-turn, the other half: when Paseo says a prompt was stopped before it was checked,
 * finds the message that never ran and hands it to `park`, which shows "Stopped before it ran" with Resend. The hooks
 * carry no prompt text, so it is known from two places only: the canceled turn's prompt in the timeline, with nothing
 * after it, or Follow-up's own send that started that turn. Anything less certain shows nothing: a turn the
 * developer stopped, a message that ran, a message that came again, one nobody recorded.
 */
export class StoppedPrompts {
  private agents = new Map<string, AgentState>();
  constructor(private o: { entries(agentId: string): Promise<TurnEntry[]>; keyOf(agentId: string): string; park(item: NewQueueItem): Promise<unknown>; /** Follow-up's own messages that never ran and get no row: whoever sent them takes it from here. */ lost(agentId: string, items: readonly { id: string }[]): Promise<unknown>; now?: () => number }) {}
  private now(): number { return this.o.now?.() ?? Date.now(); }
  private state(id: string): AgentState {
    const s = this.agents.get(id) ?? { turn: null, canceled: [], own: null };
    this.agents.set(id, s); return s;
  }
  /** Agents in memory (tests): none is kept once its turn ended normally. */
  get held(): number { return this.agents.size; }

  /** The queue's send reached `agentId`. Its text is kept only until that agent's turn ends normally. */
  sent(items: readonly QueueItem[], agentId: string | null): void {
    if (!agentId || !items.length) return;
    this.state(agentId).own = { items: items.map(i => ({ id: i.id, kind: i.kind, text: i.text, by: i.by, from: i.from, images: i.images })), messageId: items[0]!.envelope?.messageId ?? null, at: items[0]!.envelope ? Date.parse(items[0]!.envelope.at) : this.now() };
  }
  turnStarted(agentId: string, turnId: string | null): void {
    if (!turnId) return;
    const s = this.state(agentId), at = this.now();
    const last = s.canceled.at(-1);
    if (last && !last.replaced) { if (at - last.endedAt <= REPLACED_MS) last.replaced = true; else s.canceled = []; }
    s.turn = { id: turnId, at };
  }
  /** Call for every turn end. Resolves with the items it parked. */
  async turnEnded(agentId: string, outcome: { kind: string; error?: { message?: unknown } | null }, turnId: string | null): Promise<NewQueueItem[]> {
    const s = this.agents.get(agentId);
    if (!s) return [];
    if (outcome.kind === "canceled") {
      if (!turnId) return [];
      // The next turn's start can be handled before this end: then this one was replaced.
      const newer = !!s.turn && s.turn.id !== turnId;
      s.canceled = [...s.canceled, { turnId, startedAt: newer ? s.own?.at ?? s.turn!.at : s.turn?.at ?? this.now(), endedAt: this.now(), replaced: newer }].slice(-CANCELED_MAX);
      return [];
    }
    this.agents.delete(agentId);
    const canceled = s.canceled.filter(c => c.replaced && c.turnId !== turnId);
    if (!endsOnStoppedPrompt(outcome) || !canceled.length) return [];
    const entries = await this.o.entries(agentId).catch(() => null);
    if (!entries) return [];
    const parked: NewQueueItem[] = [], lost: OwnSend["items"] = [];
    for (const c of canceled) {
      lost.push(...this.lostWith(c, entries, s.own));
      for (const item of this.resend(agentId, c, entries, s.own)) { await this.o.park(item); parked.push(item); }
    }
    // Last: a receipt that can't be written never costs an answer its row.
    if (lost.length) await this.o.lost(agentId, lost);
    return parked;
  }

  /** Follow-up's own send started the stopped turn, and nothing came of it. */
  private isOurs(c: Canceled, seen: ReturnType<typeof stoppedTurn>, entries: readonly TurnEntry[], own: OwnSend): boolean {
    if (seen.state === "message" || seen.state === "other") return !!own.messageId && seen.messageIds.includes(own.messageId);
    return seen.state === "unseen" && own.at >= c.startedAt - OWN_SEND_MS && own.at <= c.endedAt && !(own.messageId && hasMessage(entries, own.messageId));
  }
  private lostWith(c: Canceled, entries: readonly TurnEntry[], own: OwnSend | null): OwnSend["items"] {
    return own && this.isOurs(c, stoppedTurn(entries, c.turnId), entries, own) ? own.items.filter(i => !RESENDABLE.includes(i.kind)) : [];
  }
  private resend(agentId: string, c: Canceled, entries: readonly TurnEntry[], own: OwnSend | null): NewQueueItem[] {
    const seen = stoppedTurn(entries, c.turnId);
    // By itself (`alone`): beside another part a /command would be read as words.
    const item = (text: string, images: number, by?: string, from?: string, part = ""): NewQueueItem => ({
      id: `stopped:${agentId}:${c.turnId}`.slice(0, 390) + part, kind: "message", key: this.o.keyOf(agentId), ref: { agentId, alone: "1" }, messageId: `stopped-${c.turnId}`.slice(0, 90) + part,
      text: textAgain(text, images),
      ...(by ? { by } : {}), ...(from ? { from } : {}), priority: "now", state: "failed" });
    // Follow-up's own send knows whose words they were, so its record wins over the row's text.
    if (own && seen.state !== "other" && this.isOurs(c, seen, entries, own)) {
      const items = own.items.filter(i => RESENDABLE.includes(i.kind) && !isTurnEndItem(i.id));
      if (!items.length) return [];
      const whole = envelopeText(items.map(i => i.text));
      // Too long for one queued message: a row for each that went in it.
      if (items.length > 1 && whole.length > QUEUE_TEXT_MAX) return items.map((i, n) => item(i.text, i.images.length, i.by, i.from, `-${n + 1}`));
      return [item(whole, items.reduce((n, i) => n + i.images.length, 0), items.find(i => i.by === "developer")?.by ?? items[0]!.by, items[0]!.from)];
    }
    if (seen.state !== "message") return [];
    const { text, images, from } = seen.message;
    return [item(text, images, from ? `agent:${from}` : "developer", from)];
  }
}
