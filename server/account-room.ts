import { baseProvider, providerKind } from "../shared/provider-support";
import { FAMILY_LABEL, resetLabel, type Family, type UsageAccount } from "../shared/usage";
import { USAGE_CEILING_PCT } from "../shared/usage-record";
import { childEnv } from "./ai-jobs";
import { claudeEndpoint, codexConfigNamesEndpoint } from "./job-models";

/**
 * Whether the account a background job would really run on has room (a-job-waits-only-for-its-own-account). A job runs
 * through its provider's CLI, so on that CLI's own login: another account near its limit neither holds it nor frees it,
 * and a job is never moved to another account. Read by `AiJobs` alone; every caller asks it.
 */

/** The account a job runs on. `login`: surely the CLI's own login. `model`: "" when it isn't certain which one runs. */
export type JobAccount = { family: Family; model: string; login: boolean };
/** `why`: one sentence, no account named. `until`: when that account has room again, null when no reset is known. */
export type AccountHold = { why: string; until: string | null };
/** `logins`: the CLIs' own logins, at most one a family, one set aside in ZeroSub included: jobs still run on it. */
export type AccountReadings = { accounts: readonly UsageAccount[]; logins: readonly UsageAccount[] };

/** Variables that give a CLI another account than its login. A proxy or a certificate doesn't. */
const OTHER_ACCOUNT: Record<Family, RegExp> = {
  claude: /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL)|CLAUDE_CODE_USE_[A-Z0-9_]+|CLAUDE_CODE_OAUTH_TOKEN)$/,
  codex: /^(OPENAI_BASE_URL|CODEX_API_KEY)$/,
};
/** Variables that make "haiku" another model. */
const OTHER_MODEL = /^ANTHROPIC_([A-Z0-9_]+_)?MODEL$/;

/** Where a provider's jobs run, or null for a provider with no usage meter: usage never holds those. */
export async function jobAccount(provider: string, model: string): Promise<JobAccount | null> {
  const family = baseProvider(provider), kind = providerKind(provider);
  if (family !== "claude" && family !== "codex") return null;
  const env = childEnv(kind?.env ?? {}, {}), endpoint = family === "claude" ? await claudeEndpoint(env) : null;
  const set = Object.entries({ ...env, ...endpoint?.env }).filter(([, v]) => v?.trim()).map(([k]) => k);
  const own = kind?.ownHome || !!kind?.command && kind.command[0]!.split("/").at(-1) !== family
    || set.some(k => OTHER_ACCOUNT[family].test(k)) || !!endpoint?.settings.apiKeyHelper
    // A key alone changes nothing for Codex's own login; a custom provider that brings one means to use it.
    || family === "codex" && (!!kind?.env.OPENAI_API_KEY?.trim() || await codexConfigNamesEndpoint(env));
  const mapped = !!endpoint?.settings.modelOverrides || set.some(k => OTHER_MODEL.test(k));
  return { family, model: mapped ? "" : model, login: !own };
}

const GENERAL: Record<string, string> = { five_hour: "5-hour", session: "5-hour", seven_day: "weekly", weekly: "weekly", weekly_all: "weekly" };
/** What a limit is called when it counts for this model, else null. A per-model limit counts only on a certain match. */
function limitName(id: string, model: string): string | null {
  if (Object.hasOwn(GENERAL, id)) return GENERAL[id]!;
  const scope = (/^weekly_model[:_](.+)$/.exec(id) ?? /^(?:weekly|seven_day)_([a-z][a-z0-9]*)$/i.exec(id))?.[1]?.toLowerCase();
  const runs = model.toLowerCase();
  return scope && runs && (scope === runs || /^[a-z]+$/.test(scope) && runs.split(/[^a-z0-9]+/).includes(scope)) ? "weekly model" : null;
}

/** The limits of one account that hold a job, the one that resets last first. An unknown reset is last of all. */
function over(account: UsageAccount, model: string, now: number): { name: string; pct: number; resetsAt: number }[] {
  return account.windows.flatMap(w => {
    const name = limitName(w.id, model), resetsAt = w.resetsAt ? Date.parse(w.resetsAt) : Infinity;
    // Past its reset the reading is of a window that is over.
    return name && w.pct > USAGE_CEILING_PCT && resetsAt > now ? [{ name, pct: w.pct, resetsAt }] : [];
  }).sort((a, b) => a.resetsAt === b.resetsAt ? b.pct - a.pct : b.resetsAt - a.resetsAt);
}
const iso = (ms: number) => Number.isFinite(ms) ? new Date(ms).toISOString() : null;

/** Why a job on this account waits and until when; null: it may run. The one place that decides it. */
export function accountHold(read: AccountReadings, job: JobAccount | null, now: number): AccountHold | null {
  if (!job) return null;
  const label = FAMILY_LABEL[job.family], login = job.login ? read.logins.find(a => a.family === job.family) : undefined;
  if (login) {
    const [last] = over(login, job.model, now);
    return last ? { why: `Waiting: the ${label} account background work uses is at ${last.pct}% of its ${last.name} limit.`, until: iso(last.resetsAt) } : null;
  }
  // Which account it is can't be known: it waits only when none of them has room, until the first one does.
  const all = read.accounts.filter(a => a.family === job.family).map(a => over(a, job.model, now)[0]?.resetsAt ?? null);
  const resets = all.filter(ms => ms !== null);
  if (!all.length || resets.length < all.length) return null;
  return { why: `Waiting: ${all.length === 1 ? `the ${label} account` : `every ${label} account`} is above ${USAGE_CEILING_PCT}% of a usage limit.`, until: iso(Math.min(...resets)) };
}

/** A held job's words where the worker writes them whole, in the developer's zone. The app adds the time itself. */
export const heldLine = (held: { why: string; until: string }, now: number, timeZone: string) => `${held.why} It continues at about ${resetLabel(held.until, now, timeZone)}.`;
