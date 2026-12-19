import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { OTHER } from "../shared/questions";
import { botText } from "./telegram-text";

/**
 * a-decision-asked-on-telegram-is-answered-there: a decision an agent opens (ask_question, a needs_you decision)
 * while it handles a question the developer asked on Telegram, or any open question while the developer is on
 * Telegram with that setting on, goes to the chat as one message with one button per option
 * (docs/channels.md#decisions), the agent's pick marked Recommended as on the card. A press, a reply with an option's
 * letter, or a reply in the developer's own words (the card's Something else) records the answer exactly like Paseo's
 * card does (Engine.answer, by the developer). A bare letter counts only while one decision is open in the chat; with
 * more, the bot asks which. Answered or closed anywhere else, the message says so and loses its buttons. Nothing here
 * loads before the first decision goes to Telegram.
 */

/** What this needs of a Follow-up question (shared/questions.ts). */
export type DecisionQuestion = {
  id: string; title: string; question: string; options: readonly { letter: string; label: string }[]; recommend?: string | null;
  answer?: { choice: string; words?: string } | null; closed?: unknown;
};

/** Where it goes: a chat, through the bot connected now. Kept here only; never printed. */
export type DecisionRoute = { chatId: number; bot: string; replyTo?: number | null };

type Open = {
  /** The button's handle (callback data is at most 64 bytes, so never the ids themselves). */
  token: string;
  chatId: number; bot: string; messageId: number;
  workspaceId: string; questionId: string; agentId: string;
  /** The message as first sent (before the filter), so the settled one is the same words with its ending changed. */
  text: string;
  options: { letter: string; label: string }[];
  at: number;
  settled: number | null;
};
type State = { version: 1; open: Open[] };

export const DECISIONS_FILE = "decisions.json";
const KEPT = 200;
const KEEP_MS = 7 * 24 * 3_600_000;
/** A reply that is only an option's letter: "b", "B.", " B) ". */
const LETTER = /^\s*([a-z])\s*[.)]?\s*$/i;

export type DecisionsOptions = {
  /** Telegram's folder (decisions.json lives there). */
  directory: string;
  /** The connected bot, or null. A message sent by another bot is never edited or answered through this one. */
  bot: () => Promise<string | null>;
  /** Through the line's one outgoing path (filter, once per key); a reply to it threads to `agentId`. Null: not sent. */
  send: (route: DecisionRoute, text: string, key: string, agentId: string, buttons: { text: string; data: string }[][]) => Promise<number | null>;
  /** Rewrite a sent message (filtered), dropping its buttons. */
  edit: (chatId: number, messageId: number, text: string) => Promise<void>;
  /** Record the developer's answer, as the card's send does (Engine.answer): a letter, or OTHER with their words. Throws when it can't (already answered). */
  answer: (workspaceId: string, questionId: string, choice: string, words?: string) => Promise<void>;
  /** The workspace's name, for "<name> needs a decision". */
  name: (workspaceId: string) => Promise<string>;
  now?: () => number;
  token?: () => string;
  log?: (line: string) => void;
};

export class TelegramDecisions {
  private state: State | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  constructor(private readonly o: DecisionsOptions) { this.now = o.now ?? Date.now; }

  /** One message per question (the key), with a button per option. False: not sent now (nothing to retry: Paseo has it). */
  forward(route: DecisionRoute, agentId: string, workspaceId: string, q: DecisionQuestion): Promise<boolean> {
    return this.locked(async () => {
      const s = await this.read();
      if (s.open.some(x => x.workspaceId === workspaceId && x.questionId === q.id) || q.answer || q.closed) return false;
      const options = q.options.map(o => ({ letter: o.letter, label: o.label }));
      const token = this.o.token?.() ?? Math.random().toString(36).slice(2, 10);
      const text = botText.decision(await this.o.name(workspaceId), { title: q.title, question: q.question, options, recommend: q.recommend ?? null });
      const buttons = options.map(o => [{ text: botText.decisionButton(o, q.recommend), data: `qa:${token}:${o.letter}` }]);
      const messageId = await this.o.send(route, text, `decision:${workspaceId}:${q.id}`, agentId, buttons).catch(error => { this.o.log?.(`telegram: a decision couldn't go to Telegram: ${String((error as Error)?.message ?? error).slice(0, 200)}`); return null; });
      if (messageId === null) return false;
      const now = this.now();
      s.open = [...s.open.filter(x => x.settled === null || now - x.settled < KEEP_MS), { token, chatId: route.chatId, bot: route.bot, messageId, workspaceId, questionId: q.id, agentId, text, options, at: now, settled: null }].slice(-KEPT);
      await this.save(s);
      return true;
    });
  }

  /** A button press (`qa:<token>:<letter>`). Returns the toast. */
  press(chatId: number, data: string): Promise<string | null> {
    const m = /^qa:([a-z0-9]+):([A-Z])$/.exec(data);
    return m ? this.choose(chatId, x => x.token === m[1], m[2]) : Promise.resolve(null);
  }

  /**
   * Whether a typed message belongs to a decision here, so it never reaches an agent as a message: any text replying to
   * an open decision's message, or a bare letter (not a reply) one of the chat's open decisions offers.
   */
  async claims(chatId: number, replyTo: number | null, text: string): Promise<boolean> {
    if (!text.trim()) return false;
    const open = await this.openIn(chatId);
    // A reply belongs to the message it replies to: a decision's, or (anything else) not ours.
    if (replyTo !== null) return open.some(x => x.messageId === replyTo);
    const letter = LETTER.exec(text)?.[1]?.toUpperCase();
    return !!letter && open.some(x => x.options.some(o => o.letter === letter));
  }

  /**
   * A message `claims` accepted. A reply answers that decision: an option's letter picks it, other words are the
   * developer's own answer (Something else). A bare letter answers the chat's only open decision; with more open, it
   * answers none and the bot asks which. Returns what the bot says back, if anything.
   */
  async typed(chatId: number, replyTo: number | null, text: string): Promise<string | null> {
    const open = await this.openIn(chatId);
    const letter = LETTER.exec(text)?.[1]?.toUpperCase() ?? null;
    const replied = replyTo !== null ? open.find(x => x.messageId === replyTo) : undefined;
    if (replied) {
      if (letter && replied.options.some(o => o.letter === letter)) { await this.choose(chatId, x => x.token === replied.token, letter); return null; }
      if (letter && replied.options.length) return botText.decisionNoSuchOption(replied.options.map(o => o.letter));
      await this.choose(chatId, x => x.token === replied.token, OTHER, text.trim());
      return null;
    }
    const offering = open.filter(x => !!letter && x.options.some(o => o.letter === letter));
    if (replyTo !== null || !letter || !offering.length) return null;
    if (open.length > 1) return botText.decisionWhich(open.length);
    await this.choose(chatId, x => x.token === offering[0].token, letter);
    return null;
  }

  /**
   * Follow-up's questions changed (the store's save): a decision answered or closed anywhere else updates its message
   * once and loses its buttons. Costs one read of decisions.json, and only once one was sent.
   */
  questionsChanged(workspaces: readonly { id: string; questions?: readonly DecisionQuestion[] }[]): Promise<void> {
    return this.locked(async () => {
      const s = await this.read();
      const bot = await this.o.bot();
      let dirty = false;
      for (const x of s.open.filter(x => x.settled === null && x.bot === bot)) {
        const q = workspaces.find(w => w.id === x.workspaceId)?.questions?.find(q => q.id === x.questionId);
        if (q && !q.answer && !q.closed) continue;
        const choice = q?.answer?.choice ?? null;
        const option = x.options.find(o => o.letter === choice) ?? null;
        const text = q?.answer ? botText.decided(x.text, { by: "paseo", letter: option?.letter ?? null, label: option?.label ?? null, words: q.answer.words ?? null }) : botText.decided(x.text, "closed");
        try { await this.o.edit(x.chatId, x.messageId, text); } catch (error) { this.o.log?.(`telegram: a decision's message couldn't be updated: ${String((error as Error)?.message ?? error).slice(0, 200)}`); }
        x.settled = this.now(); dirty = true;
      }
      if (dirty) await this.save(s);
    });
  }

  private choose(chatId: number, which: (x: Open) => boolean, letter: string, words?: string): Promise<string | null> {
    return this.locked(async () => {
      const s = await this.read();
      const x = s.open.find(x => x.chatId === chatId && which(x));
      if (!x || x.bot !== await this.o.bot()) return null;
      const option = x.options.find(o => o.letter === letter);
      if (!option && letter !== OTHER) return null;
      if (x.settled !== null) return botText.decisionAlready;
      try { await this.o.answer(x.workspaceId, x.questionId, letter, words); } catch (error) {
        // Answered or closed in Paseo a moment ago: the store's change updates the message.
        this.o.log?.(`telegram: a decision's answer wasn't taken: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        return botText.decisionAlready;
      }
      x.settled = this.now();
      await this.save(s);
      const how = option ? { by: "telegram" as const, letter, label: option.label } : { by: "telegram" as const, letter: null, label: null, words: words ?? null };
      await this.o.edit(x.chatId, x.messageId, botText.decided(x.text, how)).catch(() => undefined);
      return option ? botText.decisionSent(letter, option.label) : null;
    });
  }

  private async openIn(chatId: number): Promise<Open[]> {
    const bot = await this.o.bot();
    return (await this.read()).open.filter(x => x.chatId === chatId && x.settled === null && x.bot === bot);
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }
  private async read(): Promise<State> {
    if (this.state) return this.state;
    try {
      const s = JSON.parse(await readFile(join(this.o.directory, DECISIONS_FILE), "utf8")) as State;
      this.state = s?.version === 1 && Array.isArray(s.open) ? s : { version: 1, open: [] };
    } catch { this.state = { version: 1, open: [] }; }
    return this.state;
  }
  private async save(s: State): Promise<void> {
    await writeFileAtomic(join(this.o.directory, DECISIONS_FILE), JSON.stringify(s), { mkdir: true });
  }
}
