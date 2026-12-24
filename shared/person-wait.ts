import type { Batch, Pr, Task, Workspace } from "./model";
import { NAMED_REF_IN_TEXT, parsePrRef, prKeyOf, prRef } from "./forge";
import { conditionId, holdEnded, noProgressSends, queueTask, sendCap } from "./send-decision";
import { finishedPr } from "./finished";
import { clipText } from "./clip-text";

/**
 * a-person-wait-ends-with-its-pr: what an agent parked on a person (Batch.humanOnly, Batch.waitingOn) is only as final as what
 * it waits for. When a PR its words name merges or closes, the wait is over and the item goes out once more, saying why.
 * Failed checks with no open PR named get one look again after PARKED_LOOK_MS, unless they came back before: a red check
 * often turns on something GitHub never ties to it. Each end is latched on the answer (Batch.holdEnded), so every reader of the hold (personHeld,
 * personPart) agrees and nothing ends twice: the next answer is a new batch, and a PR that finished before that batch
 * went out ends nothing.
 */
export const PARKED_LOOK_MS = 4 * 60 * 60_000;

/** What the agent said it waits for: its person part, else the result of a human-only answer. */
const waitWords = (b: Pick<Batch, "waitingOn" | "humanOnly" | "result">) => b.waitingOn ?? (b.humanOnly ? b.result : "");

/** The PRs some words name: a link, `owner/repo#N`, or a bare `#N` this workspace tracks (its task's repository first). */
export function prsNamed(text: string, prs: readonly Pick<Pr, "key" | "repo" | "number">[], repo?: string): string[] {
  const out = new Set<string>();
  const key = (r: string, n: number) => { const k = prKeyOf(r, n); return prs.find(p => p.key.toLowerCase() === k.toLowerCase())?.key ?? k; };
  const rest = text.replace(/https?:\/\/[^\s<>()[\]"'`]+/gi, url => { const r = parsePrRef(url); if (r?.repo && r.forge !== "other") out.add(key(r.repo, r.number)); return " "; });
  for (const [, name, gap, , n] of rest.matchAll(NAMED_REF_IN_TEXT)) {
    if (name?.includes("/") && !gap) { out.add(key(name, Number(n))); continue; }
    const here = prs.filter(p => p.number === Number(n) && (!name || gap || p.repo.split("/").at(-1)!.toLowerCase() === name.toLowerCase()));
    const own = here.find(p => p.repo === repo) ?? (here.length === 1 ? here[0] : undefined);
    if (own) out.add(own.key);
  }
  return [...out];
}

/** The answers still parking a task: the latest sent one that carries it, while its PR is open. */
function parked(w: Pick<Workspace, "batches" | "prs">): { b: Batch; t: Task; named: string[] }[] {
  const seen = new Set<string>(), out: { b: Batch; t: Task; named: string[] }[] = [];
  for (const b of [...w.batches].reverse()) for (const t of b.tasks) {
    if (!b.sentAt || b.state === "cancelled" || seen.has(t.key)) continue;
    seen.add(t.key);
    if (!["completed", "blocked"].includes(b.state) || !b.settledAt || b.unacknowledged || b.movedOn || holdEnded(b, t.key) || !(b.humanOnly || b.waitingOn)) continue;
    const pr = w.prs.find(p => p.key === t.target);
    if (!pr || finishedPr(pr)) continue;
    out.push({ b, t, named: prsNamed(waitWords(b), w.prs, pr.repo).filter(k => k !== t.target) });
  }
  return out;
}

/** PRs an answer waits for that this workspace doesn't track, for the pass to read beside its own. */
export function parkedOutside(w: Pick<Workspace, "batches" | "prs">): Pr[] {
  const keys = new Set(parked(w).flatMap(p => p.named).filter(k => !w.prs.some(p => p.key === k)));
  return [...keys].map(key => { const r = parsePrRef(key)!; return { key, repo: r.repo!, number: r.number, stack: "", parent: null, disposition: null, snapshot: null, error: null }; });
}

type Seen = Pick<Pr, "key" | "snapshot">;
type End = { b: Batch; t: Task; why: string };
/** The waits that are over now. `outside`: what the pass read of `parkedOutside`. */
export function endedWaits(w: Pick<Workspace, "batches" | "prs">, outside: readonly Seen[], now: number): End[] {
  const out: End[] = [];
  for (const { b, t, named } of parked(w)) {
    const prs = named.map(k => (w.prs as readonly Seen[]).find(p => p.key === k) ?? outside.find(p => p.key === k)).filter((p): p is Seen => !!p?.snapshot);
    const over = prs.find(p => ["MERGED", "CLOSED"].includes(p.snapshot!.state) && Date.parse(p.snapshot!.mergedAt ?? p.snapshot!.closedAt ?? "") > Date.parse(b.sentAt!));
    if (over) out.push({ b, t, why: `${w.prs.some(p => p.key === over.key) ? prRef(over.key) : over.key} ${over.snapshot!.state === "MERGED" ? "merged" : "closed"} since` });
    else if (b.humanOnly && t.kind === "checks" && !queueTask(t) && !prs.some(p => p.snapshot!.state === "OPEN") && now - Date.parse(b.settledAt!) >= PARKED_LOOK_MS &&
      !w.batches.some(x => x !== b && x.tasks.some(y => conditionId(y) === conditionId(t)) && holdEnded(x, t.key)))
      out.push({ b, t, why: `the check is still red after ${PARKED_LOOK_MS / 3_600_000} hours` });
  }
  return out;
}

/**
 * Records the waits that are over, before the pass decides what goes out. Each ended condition may go out once more
 * even if it reached its cap: what it waited for changed. A blocked answer leaves the queue and Needs you with it.
 */
export function endWaits(w: Workspace, outside: readonly Seen[], now: number): void {
  const at = new Date(now).toISOString();
  for (const { b, t, why } of endedWaits(w, outside, now)) {
    const tasks = b.state === "blocked" ? b.tasks : [t];
    for (const x of tasks) if (!holdEnded(b, x.key)) b.holdEnded = [...(b.holdEnded ?? []), { key: x.key, at, why }];
    if (b.state === "blocked") b.movedOn = { at, why: "changed", reason: "What it waited for changed; the next message carries it again." };
    for (const x of tasks) {
      const over = noProgressSends(w, x) - (sendCap(x) - 1), id = conditionId(x);
      if (over > 0) w.taskRetries = { ...w.taskRetries, [id]: (w.taskRetries?.[id] ?? 0) + over };
    }
  }
}

/** How much of the agent's own words the message repeats. */
const WORDS_MAX = 240;
/** The words a message adds to an item that waited on a person, or "". `before`: the batches before it. */
export function parkedNote(before: readonly Batch[], t: Pick<Task, "key">): string {
  const b = before.findLast(b => !!b.sentAt && b.tasks.some(x => x.key === t.key)), end = b && holdEnded(b, t.key);
  if (!end) return "";
  const words = clipText(waitWords(b).replace(/\s+/g, " ").trim(), WORDS_MAX);
  return `. You left this to a person${words ? ` ("${words}")` : ""}; ${end.why}, so check it again`;
}
