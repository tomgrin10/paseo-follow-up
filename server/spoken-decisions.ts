import { createHash } from "node:crypto";
import { VOICE, type Actor } from "../shared/actor";
import { assistantAsksOf, spokenWay, type SpokenWay } from "../shared/spoken-decisions";
import { type Brief } from "../shared/brief";
import { ASSISTANT_KEY } from "../shared/assistant-key";
import { needsSource, rowCards, type DeckCard } from "../shared/catch-up";
import type { HomeModel } from "../shared/home";
import type { InboxRow } from "../shared/inbox";
import type { State, Workspace } from "../shared/model";
import { deferralUntil } from "../shared/question-later";
import { isOpen, OTHER, type Question } from "../shared/questions";
import type { ImageRef } from "../shared/images";
import type { Decision, SpokenAnswer, SpokenResult } from "../shared/spoken-decisions";

/**
 * Deciding by voice (docs/needs-you.md#deciding-by-voice, invariant `a-spoken-answer-allows-nothing`): what the voice
 * plugin may read out, in Home's order, and the one way an answer said aloud is recorded.
 *
 * - The call itself proves nothing, any program can make it: the voice plugin is asked back about exactly this answer,
 *   each time anew. No answer, another answer and "no" all record nothing.
 * - It is recorded as `VOICE`, an actor that is never the developer, so nothing that asks for their word or their press
 *   takes it for one.
 * - `mark` covers everything that was read out. It is compared in the write that records.
 */
export type SpokenDeps = {
  now?: () => number;
  /** Home as it is now, every host's filter left aside. */
  home: () => Promise<{ state: State; rows: readonly InboxRow[]; model: Pick<HomeModel, "groups">; assistant: string | null }>;
  brief: (agentId: string) => Promise<Brief | null>;
  titleOf: (agentId: string) => string | null;
  call: (plugin: string, method: string, input: unknown) => Promise<{ status: string; value?: unknown }>;
  answer: (workspaceId: string, questionId: string, choice: string, words: string | undefined, actor: Actor, images: ImageRef[], spoken: Spoken<Question>) => Promise<{ question: Question }>;
  reply: (agentId: string, input: { briefId: string; answerId: string; reply?: string; decisionId?: string; choice?: string; words?: string }, actor: Actor, spoken: Spoken<Brief>) => Promise<unknown>;
  /** "Later" keeps a question for later (gate `parked-wakes:later`). */
  later: () => Promise<boolean>;
  timeZone?: () => string | null | undefined;
};
/** What goes along with an answer into its write: `fits` throws there when it isn't what was read out, or this receipt is on it already. */
export type Spoken<T> = { receipt: string; of: string; fits: (now: T | undefined, had: { receipt: string; of: string } | null | undefined) => void };

class Stop extends Error { constructor(readonly is: SpokenResult) { super(is.result); } }
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);
const refOf = (kind: "question" | "ask", at: string, id: string) => JSON.stringify([kind, at, id]);
function parseRef(ref: string): { kind: "question" | "ask"; at: string; id: string } | null {
  try { const r = JSON.parse(ref) as unknown; return Array.isArray(r) && r.length === 3 && (r[0] === "question" || r[0] === "ask") && r.every(x => typeof x === "string") ? { kind: r[0], at: r[1], id: r[2] } : null; } catch { return null; }
}
const optionsOf = (q: { options: readonly { letter: string; label: string; consequence?: string | null }[] }) => q.options.map(({ letter, label, consequence }) => ({ letter, label, ...(consequence ? { consequence } : {}) }));

/** What of a question is read out, and so what its mark covers. */
const ofQuestion = (q: Question) => ({ title: q.title, question: q.question, options: optionsOf(q), recommend: q.recommend, background: q.background, links: q.links.length });
/** The same of an agent's ask at the end of its turn. One decision that isn't a stored question is asked with its options. */
const ofBrief = (b: Brief) => { const d = b.decisions[0]; return { title: b.ask, question: d?.question ?? b.ask, options: d ? optionsOf(d) : [], recommend: d?.recommend ?? null, background: b.context, links: b.links.length }; };
const markOf = (ref: string, read: object) => hash([ref, read]);
/** What is given out about one ask: where it is, what is read out, and the mark over both. */
export const askOf = (of: { workspaceId: string; q: Question } | { agentId: string; b: Brief }) => {
  const ref = "q" in of ? refOf("question", of.workspaceId, of.q.id) : refOf("ask", of.agentId, of.b.id), read = "q" in of ? ofQuestion(of.q) : ofBrief(of.b);
  return { ref, mark: markOf(ref, read), ...read };
};

export class SpokenDecisions {
  private readonly now: () => number;
  constructor(private readonly d: SpokenDeps) { this.now = d.now ?? Date.now; }

  /** Everything that waits for the developer, the most urgent first. Only what goes by voice carries its words. */
  async list(): Promise<Decision[]> {
    const now = this.now(), { state, rows, model, assistant } = await this.d.home(), byId = new Map(state.workspaces.filter(w => w.enable_tracking && !w.archived).map(w => [w.id, w]));
    const out: Decision[] = [], seen = new Set<string>();
    const question = (w: Workspace, q: Question, agentId: string | null, where: string | null) => {
      const ask = askOf({ workspaceId: w.id, q }); if (seen.has(ask.ref)) return; seen.add(ask.ref);
      out.push(item(spokenWay({ kind: "question", q, now }), ask, { at: q.askedAt, agentId, agent: agentId ? this.d.titleOf(agentId) : null, workspace: where }));
    };
    // "Asks you" stands above the list, so the Assistant's own come first.
    if (state.assistant) for (const q of assistantAsksOf(state, now)) question(state.assistant, q, assistant, null);
    const source = { model, ...needsSource(rows, id => byId.get(id), now) };
    const cards = (model.groups.find(g => g.id === "needs")?.items ?? []).flatMap(s => s.backlog ? [] : rowCards(s, source));
    for (const c of cards) {
      const w = c.s.workspaceId ? byId.get(c.s.workspaceId) : undefined, where = w?.title ?? null;
      if (c.kind === "question" && w) {
        const q = w.questions.find(q => q.id === c.questionId);
        if (q) question(w, q, q.askedBy ?? w.mainAgentId, where);
        else out.push(this.named(c, where));
      } else if (c.kind === "brief" && c.s.agentId) {
        const b = await this.d.brief(c.s.agentId); if (!b || b.state !== "open") continue;
        const ask = askOf({ agentId: c.s.agentId, b }); if (seen.has(ask.ref)) continue; seen.add(ask.ref);
        out.push(item(spokenWay({ kind: "ask", b }), ask, { at: b.askedAt ?? b.at, agentId: c.s.agentId, agent: this.d.titleOf(c.s.agentId), workspace: where }));
      } else if (c.kind === "permission" || c.kind === "item") out.push(this.named(c, where));
    }
    return out;
  }
  private named(c: DeckCard, workspace: string | null): Decision {
    const item = c.item as { title?: string; kind?: string; field?: unknown; opens?: unknown } | undefined;
    return { way: c.kind === "permission" || item?.field || item?.opens ? "computer" : "assistant", title: item?.title ?? c.s.title, at: null, agentId: c.s.agentId, agent: c.s.agentId ? this.d.titleOf(c.s.agentId) : null, workspace };
  }

  async answer(a: SpokenAnswer): Promise<SpokenResult> {
    const to = parseRef(a.ref); if (!to) return { result: "gone" };
    if (!await this.vouched(a)) return { result: "not-vouched" };
    const of = hash([a.ref, a.mark, a.pick, a.words]), fits = this.fits(a, of);
    try { return to.kind === "question" ? await this.question(to, a, of, fits) : await this.ask(to, a, of, fits); }
    catch (e) { if (e instanceof Stop) return e.is; throw e; }
  }
  /** Asked anew each time, not through `voucher` (it remembers for three seconds): what was switched off meanwhile counts at once. */
  private async vouched(a: SpokenAnswer): Promise<boolean> {
    const r = await this.d.call("voice", "voice.vouch", { v: 1, agent: "follow-up", message: a.receipt, text: JSON.stringify(["decide", 1, a.receipt, a.ref, a.mark, a.pick, a.words]) }).catch(() => null);
    const said = r?.status === "ok" ? r.value as { v?: unknown; counts?: unknown } | null : null;
    return said?.v === 1 && said.counts === true;
  }
  private fits(a: SpokenAnswer, of: string) {
    return (way: SpokenWay | null, read: object | null, had: { receipt: string; of: string } | null | undefined, open: boolean, until: string | null) => {
      if (had?.receipt === a.receipt) throw new Stop(had.of === of ? { result: "recorded", again: true, ...(until ? { until } : {}) } : { result: "other-content" });
      if (!read || !open) throw new Stop({ result: "gone" });
      if (markOf(a.ref, read) !== a.mark) throw new Stop({ result: "changed" });
      if (way !== "voice") throw new Stop({ result: "not-by-voice" });
    };
  }
  private async question(to: { at: string; id: string }, a: SpokenAnswer, of: string, fits: ReturnType<SpokenDecisions["fits"]>): Promise<SpokenResult> {
    const { state } = await this.d.home(), w = to.at === ASSISTANT_KEY ? state.assistant : state.workspaces.find(w => w.id === to.at), q = w?.questions.find(q => q.id === to.id);
    const check: Spoken<Question>["fits"] = (now, had) => fits(now ? spokenWay({ kind: "question", q: now, now: this.now() }) : null, now ? ofQuestion(now) : null, had, !!now && isOpen(now), now?.later?.until ?? null);
    // Said first without a write, so a repeat or a changed question costs none. The write looks again.
    check(q, q?.spoken);
    const words = a.words.trim(), later = a.pick === "later";
    if (later && !await this.d.later()) return { result: "no-later" };
    if (!later && a.pick && !q!.options.some(o => o.letter === a.pick)) return { result: "no-such-pick" };
    if (!later && !a.pick && !words) return { result: "no-such-pick" };
    const [choice, note] = later ? [[words, `later ${words}`].find(w => deferralUntil(w, this.now(), this.d.timeZone?.() ?? null)) ?? "later", undefined]
      : a.pick ? [a.pick, says(q!, a.pick, words) ? undefined : words]
      : q!.options.length ? [OTHER, words] : words.length <= CHOICE_MAX ? [words, undefined] : ["In their own words", words];
    const { question } = await this.d.answer(to.at, to.id, choice, note, VOICE, [], { receipt: a.receipt, of, fits: check });
    return { result: "recorded", ...(question.later && !question.answer ? { until: question.later.until } : {}) };
  }
  private async ask(to: { at: string; id: string }, a: SpokenAnswer, of: string, fits: ReturnType<SpokenDecisions["fits"]>): Promise<SpokenResult> {
    // An agent's ask is replaced by its next turn's, so a receipt that is known already is looked for before the card.
    const b = await this.d.brief(to.at), check: Spoken<Brief>["fits"] = (now, had) => { const mine = now?.id === to.id ? now : undefined; fits(mine ? spokenWay({ kind: "ask", b: mine }) : null, mine ? ofBrief(mine) : null, had, mine?.state === "open", null); };
    const words = a.words.trim(), d = b?.id === to.id ? b.decisions[0] : undefined;
    if (a.pick === "later") return { result: "no-later" };
    if (b?.id === to.id && (a.pick ? !d?.options.some(o => o.letter === a.pick) : !words)) return { result: "no-such-pick" };
    await this.d.reply(to.at, { briefId: to.id, answerId: a.receipt, ...(d?.options.length ? { decisionId: d.id, choice: a.pick || OTHER, words: a.pick && says(d, a.pick, words) ? undefined : words || undefined } : { reply: words }) }, VOICE, { receipt: a.receipt, of, fits: check });
    return { result: "recorded" };
  }
}
const item = (way: SpokenWay, ask: ReturnType<typeof askOf>, of: Pick<Decision, "at" | "agentId" | "agent" | "workspace">): Decision => ({ way, title: ask.title, ...of, ...(way === "voice" ? { ask } : {}) });
/** As long as a pick or a free answer is kept (`answerSchema`). */
const CHOICE_MAX = 200;
const plain = (s: string) => s.toLowerCase().replace(/[\p{P}\p{S}]/gu, " ").replace(/\s+/g, " ").trim();
/** The words only name the option that was picked, so they are no note. */
function says(q: { options: readonly { letter: string; label: string }[] }, letter: string, words: string): boolean {
  const said = plain(words), l = letter.toLowerCase();
  return !said || said === plain(q.options.find(o => o.letter === letter)?.label ?? "") || new RegExp(`^(?:option |letter )?${l}$`).test(said);
}
