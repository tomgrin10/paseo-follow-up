import { labelQueue, nextStepOf, queueStuck, type QueueState, type RepoQueue } from "../shared/merge-queue";
import { repoKey } from "../shared/reviewers";
import { prKeyOf } from "../shared/forge";
import type { GithubApi } from "./github-api";
import { withGithub } from "./github-usage";
import { ReadBackoff } from "./read-backoff";

/**
 * What a merge queue says to do about a PR it can't land (invariant STUCK): the first line of its check's summary. A
 * summary can be long, so the reads that list every check never ask for it; this one asks for that one check on that
 * one PR, once per line it shows on a head. Behind the caller: the row and the message have the line at once and the
 * next step from the read after.
 */
export const NEXT_QUERY = (number: number) => `query($owner:String!,$name:String!,$check:String!){repository(owner:$owner,name:$name){pullRequest(number:${Math.trunc(number)}){
commits(last:1){nodes{commit{checkSuites(first:5,filterBy:{checkName:$check}){nodes{checkRuns(first:1,filterBy:{checkName:$check,checkType:LATEST}){nodes{summary startedAt}}}}}}}}}}`;
/** Answers kept: one per stuck PR and line. */
const KEEP = 200;

type Stuck = { repo: string; number: number; head: string; queue: RepoQueue | null | undefined; state: QueueState | null };

export class QueueNext {
  private known = new Map<string, string | null>();
  private running = new Set<string>();
  private backoff: ReadBackoff;
  /** An answer arrived for a PR of this repository. */
  onChanged: (repo: string) => void = () => undefined;
  constructor(private api: Pick<GithubApi, "graphql">, now: () => number = Date.now) { this.backoff = new ReadBackoff(now); }
  /** The next step for a stuck PR, or null while it isn't known (then it is read) or the queue gives none. */
  of(p: Stuck): string | null {
    if (!queueStuck(p.state) || !labelQueue(p.queue) || !p.queue.check) return null;
    const key = `${prKeyOf(repoKey(p.repo), p.number)}|${p.head}|${p.state.line ?? ""}`;
    const said = this.known.get(key);
    if (said === undefined && !this.running.has(key) && !this.backoff.resting(key)) void this.read(key, p, p.queue.check);
    return said ?? null;
  }
  private async read(key: string, p: Stuck, check: string): Promise<void> {
    this.running.add(key);
    try {
      const [owner, name] = p.repo.split("/");
      const reply = await withGithub({ path: "pr-check" }, () => this.api.graphql(p.repo, NEXT_QUERY(p.number), { owner, name, check }));
      const pr = reply?.data?.repository?.pullRequest;
      if (!pr) throw new Error("Pull request unavailable");
      type Run = { summary?: unknown; startedAt?: unknown };
      const runs: Run[] = (pr.commits?.nodes?.[0]?.commit?.checkSuites?.nodes ?? []).flatMap((s: { checkRuns?: { nodes?: Run[] } } | null) => s?.checkRuns?.nodes ?? []).filter(Boolean);
      const newest = runs.sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")))[0];
      const next = nextStepOf(newest?.summary);
      this.known.set(key, next); this.backoff.succeeded(key);
      if (this.known.size > KEEP) this.known.delete(this.known.keys().next().value!);
      if (next) this.onChanged(p.repo);
    } catch (error) { this.backoff.failed(key, error); } finally { this.running.delete(key); }
  }
}
