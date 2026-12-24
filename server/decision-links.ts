import { linkify } from "../shared/links";
import { askPrs } from "../shared/presentation";
import { questionText } from "../shared/questions";
import type { ReportedDecision } from "../shared/decision-report";
import type { BundledDecision, DecisionRow } from "./decision-bundle";

/** One open decision as the Assistant reads it: every PR and page the question names or links, and the cards it points at. */
export function reportedDecision(d: BundledDecision & { row: DecisionRow }, about: { name: string; link: string | null; prs: Parameters<typeof askPrs>[0]; cards: readonly { id: string; title: string }[] }): ReportedDecision {
  const { row } = d, known = askPrs(about.prs, row.links);
  const named = linkify(row.question, known).flatMap(r => r.url ? [{ label: r.text, url: r.url }] : []);
  const below = questionText(row.question, row.links, false, known.changes).below.flatMap(l => l.url ? [{ label: l.label?.trim() || l.url, url: l.url }] : []);
  return {
    id: row.id, workspaceId: d.workspaceId, name: about.name, agentId: d.agentId, link: about.link,
    thread: d.line === "slack" && d.route.replyTo ? String(d.route.replyTo) : null,
    title: row.title, question: row.question, options: row.options, recommend: row.recommend,
    links: [...named, ...below].filter((l, i, all) => all.findIndex(x => x.url === l.url) === i),
    cards: about.cards.filter(c => row.links.some(l => l.card === c.id)).map(({ id, title }) => ({ id, title })),
    hasText: !!row.text,
  };
}
