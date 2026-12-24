import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { botText } from "./telegram-text";

/**
 * a-request-ends-where-it-started: a question the developer asked on Telegram (a context request whose `origin` is a
 * channel) gets its answer back on Telegram, whichever way the agent answered: context_reply, note_question, or its
 * own chat captured at the turn's end. A failed ask says so there, and a slow one gets one short status, never
 * silence (docs/channels.md#answers-come-back).
 *
 * The request says only which channel it came from. Who it goes to stays here, in Telegram's own folder: when an
 * asking request with a Telegram origin first shows up (the same save that created it), it is bound to the chat that
 * wrote last and the bot that was connected then. An answer never goes to another bot, or to nobody.
 */

/** What this needs of a context request (shared/catch-up.ts). */
export type RelayRequest = {
  id: string;
  workspaceId: string | null;
  askedOf: string | null;
  state: string;
  answer: string | null;
  error: string | null;
  deliveredAt: string | null;
  origin?: { channel: string } | null;
};

/**
 * Where an answer goes: a chat, through the bot it came in on, quoting the developer's message (`replyTo`). Telegram's
 * ids are numbers; Slack's DM and message ts are strings (its answer goes in that message's thread). Kept here only;
 * never printed.
 */
export type RelayRoute<C extends number | string = number> = { chatId: C; bot: string; replyTo?: C | null };

type Bound<C> = { id: string; chatId: C; bot: string; replyTo?: C | null; at: number; answered: number | null; status: number | null };
type State<C> = { version: 1; bound: Bound<C>[] };

/** What the line says about a relayed request: Telegram's by default (server/telegram-text.ts), Slack's (server/slack-text.ts). */
export type RelayText = {
  relayAnswer: (name: string, answer: string) => string;
  relayInChat: (name: string) => string;
  relayFailed: (name: string, why: string) => string;
  relayStatus: (name: string) => string;
};

export const RELAY_FILE = "relays.json";
/** How long a request may go without an answer before the developer hears that it's still on its way. */
export const RELAY_STATUS_AFTER_MS = 10 * 60_000;
/** A send that failed (Telegram unreachable) is tried again this much later. */
export const RELAY_RETRY_MS = 60_000;
/** Bindings kept: the newest this many, none older than a week once answered. */
const RELAY_KEPT = 300;
const RELAY_KEEP_MS = 7 * 24 * 3_600_000;

export type RelayReturnOptions<C extends number | string = number> = {
  /** The line's folder (relays.json lives there). */
  directory: string;
  /** The channel whose requests this answers (Telegram by default), and what it says. */
  channel?: "telegram" | "slack";
  text?: RelayText;
  /** The chat that wrote last and the connected bot; null when Telegram isn't connected or nobody wrote yet. */
  route: () => Promise<RelayRoute<C> | null>;
  /** Send through the line's one outgoing path (filtered, once per key); `agentId` is who says it, for the Assistant when they reply. False: not sent now. */
  send: (route: RelayRoute<C>, text: string, key: string, agentId: string | null) => Promise<boolean>;
  /** The workspace's name, for "<name> answered". */
  name: (workspaceId: string | null) => Promise<string>;
  now?: () => number;
  log?: (line: string) => void;
  statusAfterMs?: number;
};

export class RelayReturn<C extends number | string = number> {
  private state: State<C> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private readonly now: () => number;
  private readonly statusAfterMs: number;

  private readonly mine: (r: RelayRequest) => boolean;
  private readonly text: RelayText;
  constructor(private readonly o: RelayReturnOptions<NoInfer<C>>) {
    this.now = o.now ?? Date.now;
    const channel = o.channel ?? "telegram";
    this.mine = r => r.origin?.channel === channel;
    this.text = o.text ?? botText;
    this.statusAfterMs = o.statusAfterMs ?? RELAY_STATUS_AFTER_MS;
  }

  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; }

  /**
   * The requests changed (ContextRequests.onChange). Nothing with a Telegram origin means nothing to do: no read, no
   * write, no timer (Telegram off is zero work). Runs one at a time; a change during a run runs once more after it.
   */
  changed(requests: readonly RelayRequest[]): Promise<void> {
    if (this.stopped || !requests.some(this.mine)) return this.running ?? Promise.resolve();
    this.latest = requests;
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      try { do { this.again = false; await this.sweep(this.latest); } while (this.again && !this.stopped); }
      finally { this.running = null; }
    })();
    return this.running;
  }
  private latest: readonly RelayRequest[] = [];

  private async sweep(requests: readonly RelayRequest[]): Promise<void> {
    const s = await this.read();
    let dirty = false;
    let retry = false;
    const now = this.now();
    for (const r of requests.filter(this.mine)) {
      let b = s.bound.find(x => x.id === r.id);
      if (!b) {
        // Bound only while it is still asking: one settled before it was seen (a restart in between) is never guessed.
        if (r.state !== "asking") continue;
        const route = await this.o.route().catch(() => null);
        if (!route) continue;
        b = { id: r.id, chatId: route.chatId, bot: route.bot, replyTo: route.replyTo ?? null, at: now, answered: null, status: null };
        s.bound.push(b); dirty = true;
      }
      if (r.state === "asking") {
        if (b.status !== null || !r.deliveredAt || now - Date.parse(r.deliveredAt) < this.statusAfterMs) continue;
        const sent = await this.post(b, this.text.relayStatus(await this.o.name(r.workspaceId)), `relay-status:${r.id}`, r.askedOf);
        if (sent) { b.status = now; dirty = true; } else retry = true;
        continue;
      }
      if (b.answered !== null) continue;
      const text = settledText(r, await this.o.name(r.workspaceId), this.text);
      const sent = text === null ? true : await this.post(b, text, `relay:${r.id}`, r.askedOf);
      if (sent) { b.answered = now; dirty = true; } else retry = true;
    }
    if (dirty) {
      s.bound = s.bound.filter(x => x.answered === null || now - x.answered < RELAY_KEEP_MS).slice(-RELAY_KEPT);
      await this.save(s);
    }
    this.schedule(requests, retry);
  }

  /**
   * Where a decision the agent opens while it handles a question from Telegram goes (ask_question or a needs_you
   * decision): the chat that asked, on the bot it came in on (server/telegram-decisions.ts sends it). Null: none.
   */
  async routeFor(agentId: string, requests: readonly RelayRequest[]): Promise<RelayRoute<C> | null> {
    const r = requests.findLast(x => this.mine(x) && x.askedOf === agentId && x.state === "asking" && !!x.deliveredAt);
    if (!r || this.stopped) return null;
    const b = (await this.read()).bound.find(x => x.id === r.id);
    const now = b ? await this.o.route().catch(() => null) : null;
    return b && now?.bot === b.bot ? { chatId: b.chatId, bot: b.bot, replyTo: b.replyTo ?? null } : null;
  }

  /** Sends on the bot that got the question only; another bot connected since means the answer stays in Paseo. */
  private async post(b: Bound<C>, text: string, key: string, agentId: string | null): Promise<boolean> {
    const now = await this.o.route().catch(() => null);
    if (!now || now.bot !== b.bot) return false;
    try { return await this.o.send({ chatId: b.chatId, bot: b.bot, replyTo: b.replyTo ?? null }, text, key, agentId); }
    catch (error) { this.o.log?.(`${this.o.channel ?? "telegram"}: an answer couldn't go back yet: ${String((error as Error)?.message ?? error).slice(0, 200)}`); return false; }
  }

  /** The next thing due: a slow request's status, or a retry. Only while something with a Telegram origin waits. */
  private schedule(requests: readonly RelayRequest[], retry: boolean): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.stopped) return;
    const s = this.state!;
    const now = this.now();
    let due = retry ? now + RELAY_RETRY_MS : Infinity;
    for (const r of requests.filter(this.mine)) {
      const b = s.bound.find(x => x.id === r.id);
      if (b && r.state === "asking" && b.status === null && r.deliveredAt) due = Math.min(due, Date.parse(r.deliveredAt) + this.statusAfterMs);
    }
    if (due === Infinity) return;
    this.timer = setTimeout(() => { this.timer = null; void this.changed(this.latest); }, Math.max(0, due - now));
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async read(): Promise<State<C>> {
    if (this.state) return this.state;
    try {
      const s = JSON.parse(await readFile(join(this.o.directory, RELAY_FILE), "utf8")) as State<C>;
      this.state = s?.version === 1 && Array.isArray(s.bound) ? s : { version: 1, bound: [] };
    } catch { this.state = { version: 1, bound: [] }; }
    return this.state;
  }
  private async save(s: State<C>): Promise<void> {
    await writeFileAtomic(join(this.o.directory, RELAY_FILE), JSON.stringify(s), { mkdir: true });
  }
}

/** What goes back once a request settled; null when nothing should (the developer withdrew it). */
export function settledText(r: RelayRequest, name: string, text: RelayText = botText): string | null {
  if (r.state === "answered" || (r.state === "chat" && r.answer)) return text.relayAnswer(name, r.answer ?? "");
  if (r.state === "chat") return text.relayInChat(name);
  if (r.state === "failed") return text.relayFailed(name, r.error ?? "");
  return null;
}
