import { forgeOf, refOf } from "./forge";

/**
 * Rerun failed checks (invariant 476, `rerun-failed-checks-is-one-action`): one action, built once, that every surface
 * draws (the Pull requests page's row, pane and batch bar, the workspace PR sheet on Home and in the panel, the
 * Needs-you card about failed checks) and agents call (`rerun_checks`, `pr_batch` `rerun_checks`). This file holds its
 * words and the one rule for when it is offered; the run itself is `PrActions.rerunChecks` (server/pr-actions.ts),
 * whose GitHub calls are `Github.rerunFailed` (server/github.ts).
 */
export const RERUN_LABEL = "Rerun failed checks";
/** The batch bar's and a short row's words. */
export const RERUN_SHORT = "Rerun checks";
export const RERUN_RUNNING = "Rerunning…";
export const RERUN_DONE = "Checks rerunning";
/** How long a rerun at one head holds a second click: GitHub takes a moment to show the checks running again. */
export const RERUN_HOLD_MS = 2 * 60_000;
/**
 * A check run GitHub finished as one of these is one a rerun can retry (`action_required` waits on a person): failures,
 * and the cancelled and stale runs `checkVerdict` names cancelled (invariant 855), so every cancelled check offered is rerun.
 */
export const RERUN_CONCLUSIONS: ReadonlySet<string> = new Set(["failure", "timed_out", "cancelled", "stale", "startup_failure"]);

/** What the rule reads about a PR: its state, how many checks fail, where it lives and whether the developer can write there. */
export type RerunSubject = { repo: string; state: string; failed: number; head: string; canWrite?: boolean };

/**
 * Why Rerun failed checks can't run on this PR, or null when it can. Every surface offers the action only when this is
 * null (invariant 8: never offer an action the server will refuse), and the server asks it again before running.
 */
export function rerunBlock(s: RerunSubject): string | null {
  if (s.state !== "OPEN") return "not open";
  if (!s.head) return "its checks aren't read yet";
  if (s.failed <= 0) return "no failed checks";
  // Rerunning a workflow needs write access to the repository (GitHub's actions:write; GitLab's Developer role).
  if (s.canWrite === false) return "needs write access to rerun";
  return null;
}

/** What one rerun did, in a sentence: "Rerunning lint and test on #12." / "…; deploy/preview reports as a status, rerun it where it runs." */
export function rerunResultText(repo: string, number: number, out: { reran: readonly string[]; external: readonly string[]; statuses: readonly string[] }): string {
  const ref = refOf(repo, number);
  const names = (xs: readonly string[]) => xs.length <= 3 ? and(xs) : `${xs.slice(0, 3).join(", ")} and ${xs.length - 3} more`;
  const parts: string[] = [];
  if (out.reran.length) parts.push(`Rerunning ${names(out.reran)} on ${ref}.`);
  if (out.external.length) parts.push(`Asked ${names(out.external)} to run again.`);
  if (out.statuses.length) parts.push(`${names(out.statuses)} ${out.statuses.length === 1 ? "reports" : "report"} as a commit status: rerun ${out.statuses.length === 1 ? "it" : "them"} where ${out.statuses.length === 1 ? "it runs" : "they run"}.`);
  return parts.join(" ") || `Nothing on ${ref} could be rerun: no failed ${forgeOf(repo) === "gitlab" ? "jobs in its latest pipeline" : "check runs on its latest commit"}.`;
}
const and = (xs: readonly string[]) => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;

/** What the checks actions read of a tracked PR: its key, state and failing checks (a full workspace's PR or a list's). */
export type ChecksPr = { key: string; snapshot?: { state?: string; failedChecks?: readonly string[]; otherFailedChecks?: readonly string[]; cancelledChecks?: readonly string[] } | null };

/** A tracked PR's failing checks as Rerun failed checks reads them (invariant 476): required and optional alike, and required ones cancelled with nothing newer (invariant 855). */
export function rerunFailed(pr: Pick<ChecksPr, "snapshot">): string[] {
  return [...pr.snapshot?.failedChecks ?? [], ...pr.snapshot?.otherFailedChecks ?? [], ...pr.snapshot?.cancelledChecks ?? []];
}

/** The workspace's only open PR with failing checks, or null: what a repair (a batch's Send) offers Rerun for. */
export function onlyFailingPr<P extends ChecksPr>(prs: readonly P[] | undefined): P | null {
  const failing = (prs ?? []).filter(p => p.snapshot?.state === "OPEN" && rerunFailed(p).length > 0);
  return failing.length === 1 ? failing[0] : null;
}

/** What a Needs-you card says about its subject: the PRs it names, and whether it states an ask at all. */
export type ChecksCard = { kind: string; factsPr?: string | null; moves?: readonly { prKey?: string | null }[]; links?: readonly { pr?: string | null }[] };

/** The PR a card names: its facts' PR, else a move's, else a link's; null when it names none. */
export function cardPrKey(card: ChecksCard): string | null {
  return card.factsPr ?? card.moves?.find(m => m.prKey)?.prKey ?? card.links?.find(l => l.pr)?.pr ?? null;
}

/**
 * The PR a Needs-you card's checks actions (Rerun failed checks) speak for, or null for none
 * (`a-checks-action-names-its-own-pr`). A card that names a PR speaks for that PR only. A card that names none speaks
 * for the workspace's only failing PR only when it states no ask of its own (kind "unknown": Follow-up's own line, such
 * as "1 repair ready"); an agent's ask, a permission, an error or a decision is about something else, so it gets no
 * checks action from a PR it never named. 2026-12-17: an action card asking the developer to renew a login showed
 * "Rerun failed checks" because its workspace had one failing PR.
 */
export function cardChecksPr<P extends ChecksPr>(card: ChecksCard, prs: readonly P[] | undefined): P | null {
  const named = cardPrKey(card);
  if (named) return (prs ?? []).find(p => p.key === named) ?? null;
  return card.kind === "unknown" ? onlyFailingPr(prs) : null;
}
