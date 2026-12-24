import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";

/**
 * a-request-ends-where-it-started: where on a line a question was asked, for the decisions an agent opens while it
 * handles that question (server/telegram-decisions.ts sends them). The question's answer goes to the Assistant
 * (server/answers-back.ts), which tells the developer.
 *
 * The request says only which channel it came from. Who it goes to stays here, in the line's own folder: when an
 * asking request from that line first shows up (the same save that created it), it is bound to the chat that wrote
 * last and the bot that was connected then. A decision never goes to another bot, or to nobody.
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
 * Where a decision goes: a chat, through the bot it came in on, quoting the developer's message (`replyTo`). Telegram's
 * ids are numbers; Slack's DM and message ts are strings (it goes in that message's thread). Kept here only;
 * never printed.
 */
export type RelayRoute<C extends number | string = number> = { chatId: C; bot: string; replyTo?: C | null };

/** `answered`: when it settled. Kept with `status` in the shape 2.11.0-beta.4 reads, so after a rollback it never sends an answer the Assistant had. */
type Bound<C> = { id: string; chatId: C; bot: string; replyTo?: C | null; at: number; answered: number | null; status: number | null };
type State<C> = { version: 1; bound: Bound<C>[] };

export const RELAY_FILE = "relays.json";
/** Bindings kept: the newest this many, none older than a week once answered. */
const RELAY_KEPT = 300;
const RELAY_KEEP_MS = 7 * 24 * 3_600_000;

export type RelayReturnOptions<C extends number | string = number> = {
  /** The line's folder (relays.json lives there). */
  directory: string;
  /** The channel whose requests this binds (Telegram by default). */
  channel?: "telegram" | "slack";
  /** The chat that wrote last and the connected bot; null when Telegram isn't connected or nobody wrote yet. */
  route: () => Promise<RelayRoute<C> | null>;
  now?: () => number;
};

export class RelayReturn<C extends number | string = number> {
  private state: State<C> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private readonly now: () => number;

  private readonly mine: (r: RelayRequest) => boolean;
  constructor(private readonly o: RelayReturnOptions<NoInfer<C>>) {
    this.now = o.now ?? Date.now;
    const channel = o.channel ?? "telegram";
    this.mine = r => r.origin?.channel === channel;
  }

  stop(): void { this.stopped = true; }

  /**
   * The requests changed (ContextRequests.onChange). Nothing from this line means nothing to do: no read, no
   * write (a line that is off is zero work). Runs one at a time; a change during a run runs once more after it.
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
      if (r.state !== "asking" && b.answered === null) { b.answered = now; dirty = true; }
    }
    if (dirty) {
      s.bound = s.bound.filter(x => x.answered === null || now - x.answered < RELAY_KEEP_MS).slice(-RELAY_KEPT);
      await this.save(s);
    }
  }

  /**
   * Where a decision the agent opens while it handles a question from the line goes (ask_question or a needs_you
   * decision): the chat that asked, on the bot it came in on (server/telegram-decisions.ts sends it). Null: none.
   */
  async routeFor(agentId: string, requests: readonly RelayRequest[]): Promise<RelayRoute<C> | null> {
    const r = requests.findLast(x => this.mine(x) && x.askedOf === agentId && x.state === "asking" && !!x.deliveredAt);
    if (!r || this.stopped) return null;
    const b = (await this.read()).bound.find(x => x.id === r.id);
    const now = b ? await this.o.route().catch(() => null) : null;
    return b && now?.bot === b.bot ? { chatId: b.chatId, bot: b.bot, replyTo: b.replyTo ?? null } : null;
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
