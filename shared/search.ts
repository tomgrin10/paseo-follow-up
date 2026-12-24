import { layoutHint, withLayouts } from "./layout-swap/index.mjs";
import { byRank, excerpt, FIELD_LABEL, indexDocs as indexAny, queryTokens, search as searchDocs, tokenize, tokenMatch, withinOneEdit } from "./workspace-search/index.mjs";
import type { Range, SearchDoc as Doc, SearchField, SearchHit as Hit, SearchIndex as Index } from "./workspace-search/index.mjs";
import type { HomeGroupId, HomeModel, PaseoWorkspaceLite } from "./home";
import type { ArchivedListWorkspace, ListWorkspace as Workspace } from "./list";
import type { SettledPr } from "./lite-list";
import { linkedSearchText, type LinkedSearchItem } from "./linked-display";
import { prRef, bareRef } from "./forge";

/**
 * Home's omnibox search (1.3.0-beta.2). Pure and client-side: the index is built once per model change and every
 * keystroke only walks it, so 100 workspaces and 200 agents stay instant with no RPC.
 *
 * The matcher and the ranking are the kit's `workspace-search` (shared/workspace-search/, vendored from
 * paseo-plugin-kit), the same one Send to Paseo uses, so the same words find the same workspaces in the same order in
 * both. This file builds Follow-up's documents and rows, and adds the wrong-keyboard-layout search. Change how words
 * match or rank in the kit, never here.
 *
 * Every search over workspaces orders by one rank first (`byRank`; invariant
 * one-ranking-for-every-workspace-search): a title match, then linked items, branch and PR, then the rest of the row.
 * Ties break by score. The sidebar view's filter lists Home's search results (`homeSearchResults`).
 */

export { byRank, excerpt, FIELD_LABEL, queryTokens, tokenMatch, withinOneEdit };
export type { Range, SearchField };
/** `key`: the Home row key the result selects. "archived" only shows while searching, under its own header at the bottom. */
export type SearchDoc = Doc<HomeGroupId>;
export type SearchIndex = Index<HomeGroupId>;
export type SearchHit = Hit<HomeGroupId>;
export const indexDocs: (docs: readonly SearchDoc[]) => SearchIndex = indexAny;

/**
 * Every workstream matching all the query's tokens, best first. Archived ones come last, after every live one; inside
 * each, matches of the words as typed come before those of another keyboard layout. An empty query returns nothing:
 * Home shows its groups instead.
 */
export const search = (index: SearchIndex, query: string, now = Date.now(), limit = 60, physical?: string | null): SearchHit[] =>
  searchDocs(index, query, { now, limit, withLayouts, physical });

/** The quiet "Showing results for" line (shared/layout-swap/): only when a converted query finds more. */
export { layoutHint };

/** Reuse the workspace matcher for agent-tool filters too. */
export function searchRows<T>(rows: readonly T[], fields: (row: T) => SearchDoc["fields"], query: string, now = Date.now()): T[] {
  if (!query.trim()) return [...rows];
  const index = indexDocs(rows.map((r, i) => ({ key: String(i), title: "", group: "quiet", at: null, fields: fields(r) })));
  return search(index, query, now, Infinity).map(h => rows[Number(h.key)]);
}

/** Overlapping and touching ranges as one, in order. */
function merge(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Range[] = [];
  for (const r of sorted) { const last = out.at(-1); if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push([...r] as Range); }
  return out;
}

/** Splits text into plain and highlighted runs for rendering. */
export function highlightRuns(text: string, ranges: Range[]): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  let i = 0;
  for (const [s, e] of ranges) {
    if (s > i) out.push({ text: text.slice(i, s), hit: false });
    if (e > s) out.push({ text: text.slice(s, e), hit: true });
    i = Math.max(i, e);
  }
  if (i < text.length) out.push({ text: text.slice(i), hit: false });
  return out;
}

// ---------- the omnibox seam ----------

/**
 * One row of the omnibox. Home's own provider returns workstreams; the Overseer's provider adds one
 * "Ask the Overseer: <query>" row (1.4.0-beta.0), always listed last.
 */
export type WorkspaceItem = { provider: string; key: string; hit: SearchHit; ask?: undefined };
export type AskItem = { provider: "overseer"; key: typeof ASK_KEY; ask: string; hit?: undefined };
export type OmniboxItem = WorkspaceItem | AskItem;
export type OmniboxProvider = { id: string; results(query: string): OmniboxItem[] };
export const ASK_KEY = "ask:overseer";
/** The longest ask the omnibox sends; anything longer belongs in the Overseer's reply box. */
export const ASK_MAX = 2000;
/** Results of every provider, in provider order; each provider ranks its own. An ask row always goes last. */
export function omniboxResults(providers: readonly OmniboxProvider[], query: string): OmniboxItem[] {
  const all = providers.flatMap(p => p.results(query));
  return [...all.filter(i => !i.ask), ...all.filter(i => i.ask)];
}
/** The Overseer's row: the query as it was typed, trimmed. Nothing while the Overseer is off or the query is blank. */
export function overseerProvider(enabled: boolean): OmniboxProvider {
  return { id: "overseer", results: query => {
    const ask = query.trim().replace(/\s+/g, " ");
    return enabled && ask && ask.length <= ASK_MAX ? [{ provider: "overseer", key: ASK_KEY, ask }] : [];
  } };
}
/**
 * The row Enter picks before any arrow key: the first one, except a lone one-word ask. That is usually a typo or
 * a search that missed, and Enter must not send it to an agent; ↓ or a tap still picks it.
 */
export function defaultActive(results: readonly OmniboxItem[] | null): number {
  return results?.length === 1 && results[0].ask !== undefined && !/\s/.test(results[0].ask) ? -1 : 0;
}
export function workspaceProvider(index: SearchIndex, now = Date.now(), physical?: string | null): OmniboxProvider {
  return { id: "workspaces", results: query => search(index, query, now, 60, physical).map(hit => ({ provider: "workspaces", key: hit.key, hit })) };
}

// ---------- documents from Home's sources ----------


/** An agent as search needs it: its title and where it works. Subagents count for their workspace. */
export type AgentLite = { id: string; title: string | null; workspaceId: string | null };

/**
 * One document per Home row, plus Follow-up's archived workspaces. A workspace row carries every agent title in
 * that workspace; an agent row (one of several roots) carries its own title too.
 */
export function homeSearchDocs(input: { model: HomeModel; paseo: PaseoWorkspaceLite[]; tracked: Workspace[]; archived?: ArchivedListWorkspace[]; agents?: AgentLite[]; linked?: Record<string, readonly LinkedSearchItem[]> }): SearchDoc[] {
  const paseo = new Map(input.paseo.map(p => [p.id, p]));
  const tracked = new Map(input.tracked.map(w => [w.id, w]));
  const agentsBy = new Map<string, string[]>();
  for (const a of input.agents ?? []) if (a.workspaceId && a.title) agentsBy.set(a.workspaceId, [...agentsBy.get(a.workspaceId) ?? [], a.title]);
  const workspaceFields = (id: string | null, w: Pick<Workspace | ArchivedListWorkspace, "prs"> & { settledPrs?: readonly SettledPr[] } | undefined): SearchDoc["fields"] => {
    if (!id) return [];
    const p = paseo.get(id);
    const out: SearchDoc["fields"] = [];
    if (p?.branch) out.push({ field: "branch", text: p.branch });
    const prs = new Map<string, string>();
    if (p?.pr) prs.set(String(p.pr.number ?? p.pr.title), `${p.pr.number ? `${bareRef(p.pr.number)} ` : ""}${p.pr.title}`);
    // The settled PRs the list carries only in search form (shared/lite-list.ts) are found by number and title too.
    const every = [...w?.prs ?? [], ...w?.settledPrs ?? []];
    // By key: two repositories' #24 are two PRs (by number, the later one hid the other, and which one depended on order).
    for (const pr of every) { prs.delete(String(pr.number)); prs.set(pr.key, `${prRef(pr.key)}${pr.snapshot?.title ? ` ${pr.snapshot.title}` : ""}`); }
    for (const text of prs.values()) out.push({ field: "pr", text });
    // Stack names are usually the branch.
    for (const stack of new Set(every.map(pr => pr.stack))) if (stack && stack !== p?.branch && !stack.startsWith("PR #")) out.push({ field: "branch", text: stack });
    for (const title of new Set(agentsBy.get(id) ?? [])) out.push({ field: "agent", text: title });
    for (const text of new Set((input.linked?.[id] ?? []).map(linkedSearchText))) if (text) out.push({ field: "linked", text });
    return out;
  };
  const docs: SearchDoc[] = [];
  for (const g of input.model.groups) for (const s of g.items) {
    const w = s.workspaceId ? tracked.get(s.workspaceId) : undefined;
    docs.push({ key: s.key, title: s.agent ? `${s.title} › ${s.agent}` : s.title, group: g.id, at: s.activityAt ?? s.at, fields: [
      { field: "name", text: s.agent ? `${s.title} › ${s.agent}` : s.title },
      ...(w && w.title !== s.title ? [{ field: "name" as const, text: w.title }] : []),
      ...workspaceFields(s.workspaceId, w),
      ...(s.project ? [{ field: "project" as const, text: s.project }] : []),
      ...(s.line ? [{ field: "ask" as const, text: s.line }] : []),
      ...(w?.goal && w.goal !== w.title ? [{ field: "ask" as const, text: w.goal }] : []),
    ] });
  }
  for (const w of input.archived ?? []) {
    if (input.model.byKey.has(`ws:${w.id}`)) continue;
    docs.push({ key: `ws:${w.id}`, title: w.title, group: "archived", at: w.updatedAt, fields: [{ field: "name", text: w.title }, ...workspaceFields(w.id, w)] });
  }
  return docs;
}

// ---------- item lists inside a workspace (section search) ----------

/**
 * One searchable field of a list item. `shown`: the row already draws this text, so a match there is highlighted in
 * place; a match only in a hidden field (a task's evidence, a PR's branch or check) becomes line 2, "<label> · excerpt".
 */
export type ItemField = { label: string; text: string; shown: boolean };
export type ItemHit = {
  /** Matched words per field, in the order `fields` gave them (empty when that field didn't match). */
  ranges: Range[][];
  /** The hidden field to show as line 2 when the shown fields don't explain the match. */
  via: { label: string; text: string; ranges: Range[] } | null;
  /** The query as typed on another keyboard layout that found it; absent on typed matches. */
  layoutQuery?: string;
};
/**
 * The workspace panel's section search: the same matcher as every workspace search (`tokenMatch`, invariant
 * one-ranking-for-every-workspace-search), applied as a filter. Every query token must match a word of some field.
 * It never re-ranks: an item list keeps its own order. An empty query returns null (not searching).
 */
export function filterItems<T>(items: readonly T[], fieldsOf: (item: T) => readonly ItemField[], query: string, physical?: string | null): { item: T; hit: ItemHit }[] | null {
  if (!queryTokens(query).length) return null;
  // Typed matches, then what the query typed on another layout finds (invariant 283), back in the list's own order.
  const found = withLayouts(query, q => filterTyped(items, fieldsOf, q), { keyOf: r => r.item, physical });
  const order = new Map(items.map((item, i) => [item, i]));
  return found.map(r => r.layoutQuery ? { item: r.hit.item, hit: { ...r.hit.hit, layoutQuery: r.layoutQuery } } : r.hit)
    .sort((a, b) => order.get(a.item)! - order.get(b.item)!);
}

function filterTyped<T>(items: readonly T[], fieldsOf: (item: T) => readonly ItemField[], query: string): { item: T; hit: ItemHit }[] {
  const qs = queryTokens(query);
  if (!qs.length) return [];
  const out: { item: T; hit: ItemHit }[] = [];
  for (const item of items) {
    const fields = fieldsOf(item);
    const parts = fields.map(f => ({ f, tokens: tokenize(f.text) }));
    const ranges: Range[][] = parts.map(() => []);
    // Per query token, the fields it matched in.
    const where: Set<number>[] = [];
    let ok = true;
    for (const q of qs) {
      const at = new Set<number>();
      parts.forEach((p, i) => { for (const token of p.tokens) if (tokenMatch(q, token.t)) { at.add(i); if (token.end > token.start) ranges[i].push([token.start, token.end]); } });
      if (!at.size) { ok = false; break; }
      where.push(at);
    }
    if (!ok) continue;
    const merged = ranges.map(merge);
    const coveredByShown = where.every(at => [...at].some(i => fields[i].shown));
    const hidden = coveredByShown ? -1 : fields.findIndex((f, i) => !f.shown && merged[i].length > 0);
    out.push({ item, hit: { ranges: merged, via: hidden >= 0 ? { label: fields[hidden].label, text: fields[hidden].text, ranges: merged[hidden] } : null } });
  }
  return out;
}

// ---------- hits on list rows ----------

/**
 * What a search hit shows on the list's own Row (search-row-is-the-list-row): the matched words highlighted in place
 * in the title (and "› agent") and in the ask line, or, when the match is in a field the row doesn't show (PR, branch,
 * linked item, agent, project, goal), that field as line 2: "<Field> · excerpt".
 */
export type RowHit = { titleRanges: Range[]; agentRanges: Range[]; lineRanges: Range[] | null; via: SearchHit["via"] };
export function rowHit(hit: SearchHit, row: { title: string; agent?: string | null; line?: string }): RowHit {
  const cut = row.title.length;
  const titleRanges = hit.titleRanges.filter(r => r[0] < cut).map(r => [r[0], Math.min(r[1], cut)] as Range);
  const agentAt = cut + " › ".length;
  const agentRanges = row.agent ? hit.titleRanges.filter(r => r[0] >= agentAt).map(r => [r[0] - agentAt, r[1] - agentAt] as Range) : [];
  // The ask the row already shows: highlight it there instead of repeating it under a label.
  if (hit.via?.field === "ask" && row.line && hit.via.text === row.line) return { titleRanges, agentRanges, lineRanges: hit.via.ranges, via: null };
  return { titleRanges, agentRanges, lineRanges: null, via: hit.via };
}

const sameRanges = (a: Range[] | null | undefined, b: Range[] | null | undefined) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((r, i) => r[0] === b[i]![0] && r[1] === b[i]![1]));
/**
 * typing-never-redraws-unchanged-rows (invariant 148): two hits draw the same row when their highlights and their
 * "<Field> · excerpt" line are equal. Each key builds new hit objects, so Row compares them by this, not by identity.
 */
export function sameHit(a: RowHit | null | undefined, b: RowHit | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  return sameRanges(a.titleRanges, b.titleRanges) && sameRanges(a.agentRanges, b.agentRanges) && sameRanges(a.lineRanges, b.lineRanges)
    && (a.via === b.via || (!!a.via && !!b.via && a.via.field === b.via.field && a.via.text === b.via.text && sameRanges(a.via.ranges, b.via.ranges)));
}

/** The line under the sidebar's results: what a search covers (every workspace, past Display's filters) and, with keys, Esc. */
export function searchFooter(displayFiltered: boolean, touch: boolean): string {
  const scope = displayFiltered ? "Searching all workspaces, past your filters" : "Searching all workspaces";
  return touch ? scope : `${scope} · Esc clears`;
}

/**
 * The sidebar filter's keyboard stops (one-keyboard-walk-for-every-list): its Overseer row first when it's drawn
 * (`lead`), then the results in order. `stop` is clamped; `active` indexes `results` (-1 while the Overseer is active).
 */
export function filterStop(lead: boolean, results: number, stop: number): { stops: number; active: number; overseerActive: boolean } {
  const first = lead ? 1 : 0;
  const stops = first + results;
  const shown = Math.min(Math.max(0, stop), Math.max(0, stops - 1));
  const overseerActive = lead && shown === 0;
  return { stops, active: overseerActive ? -1 : shown - first, overseerActive };
}

/**
 * Home's search results, the one list every workspace search draws (sidebar-filter-uses-home-search): workspace hits
 * ranked by `byRank` (ties by score), archived ones last, then any extra providers and, when `askOn`, the Overseer's
 * ask row. Home's omnibox and the sidebar view's "Filter workspaces" both call this, so for one query they show the
 * same rows in the same order; the sidebar has no ask (`askOn` off). An empty query lists nothing.
 */
export function homeSearchResults(index: SearchIndex, query: string, opts: { now?: number; physical?: string | null; askOn?: boolean; extra?: readonly OmniboxProvider[] } = {}): OmniboxItem[] {
  return omniboxResults([workspaceProvider(index, opts.now ?? Date.now(), opts.physical), ...(opts.extra ?? []), overseerProvider(!!opts.askOn)], query);
}
