import { createHash } from "node:crypto";
import type { RankInputs } from "../shared/ranker";

/**
 * What a ranking read, part by part, so the next one can say which parts changed (a-ranking-says-what-changed). Each part
 * is a list of short hashes, one an entry; a part changed when it holds an entry the last ranking didn't have. So a merged
 * PR shows under "merged PRs" and not as a change of the open ones. Hashes only: ranker.json never holds the material.
 */
export type RankSeen = Record<string, string[]>;
/** Rankings the log keeps: over a week of an hourly ranking's workdays. */
export const RANKINGS_KEPT = 80;
/** Places a logged ranking keeps: the first ten, and room to see what came near them. */
export const RANKED_KEPT = 15;

/** No result yet (`WorkstreamPr.checks`). */
const RUNNING = /^(pending|not_started|unknown)$/;
const short = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 10);

export function rankSeen(inputs: RankInputs, rules: string): RankSeen {
  const live = inputs.workstreams.filter(w => !w.dormant);
  const rows = (f: (w: RankInputs["workstreams"][number]) => unknown) => live.map(w => short([w.id, f(w)]));
  // "#12 open checks passed" is the PR, its state and how its checks ended.
  const prs = live.flatMap(w => w.prs.map(p => { const [head, checks] = p.split(" checks "); const [ref, ...state] = head.split(" "); return { id: w.id, ref, state: state.join(" "), checks }; }));
  const pick = (f: (p: (typeof prs)[number]) => boolean, of: (p: (typeof prs)[number]) => unknown[]) => prs.filter(f).map(p => short(of(p)));
  // Everything from outside is one entry a part: any change to it shows.
  const whole = (x: readonly unknown[] | null | undefined) => x?.length ? [short(x.map(i => JSON.stringify(i)).sort())] : [short(null)];
  return {
    "workspaces": rows(() => null), "titles": rows(w => w.title), "branches": rows(w => w.branch), "keys": rows(w => w.keys),
    "asks": rows(w => w.ask), "needs you": rows(w => w.group === "needs"), "agents": rows(w => w.group),
    "PRs": pick(p => p.state !== "merged", p => [p.id, p.ref, p.state]), "merged PRs": rows(w => w.prs.filter(p => /^\S+ merged\b/.test(p)).length), // a count: a long-lived workspace has hundreds
    "checks": pick(p => p.state !== "merged" && !!p.checks && !RUNNING.test(p.checks), p => [p.id, p.ref, p.checks]),
    "running checks": pick(p => p.state !== "merged" && !!p.checks && RUNNING.test(p.checks), p => [p.id, p.ref]),
    "linear": whole(inputs.linear.map(({ url: _url, ...i }) => i)), "chat": whole(inputs.slack.map(m => [m.where, m.who, m.text])),
    "reviews": whole(inputs.github.map(r => [r.repo, r.number, r.title])), "plan": whole(inputs.planning?.items.map(i => [i.level, i.title, i.keys])),
    "calendar": whole(inputs.calendar?.map(e => [e.start, e.title])), "mail": whole(inputs.mail?.map(m => [m.who, m.text])),
    "notes": whole(inputs.compass?.map(n => [n.source, n.role, n.strength, n.until, n.what, n.workspace, n.by, n.quote])),
    "other sources": whole(inputs.asks?.map(a => [a.source, a.items.map(i => [i.title, i.why, i.due])])), "rules": [short(rules)],
  };
}

/** The parts with an entry the last ranking didn't have. A part it never recorded counts as changed. */
export function newParts(last: RankSeen, now: RankSeen): string[] {
  return Object.keys(now).filter(k => { const had = last[k] && new Set(last[k]); return !had || now[k].some(e => !had.has(e)); });
}
