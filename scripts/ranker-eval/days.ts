/**
 * The ranker eval's invented days (scripts/ranker-eval/run.ts). Every name, key, repo and message is made up
 * (acme, example/app, invented people); nothing comes from live data.
 *
 * Each day holds everything that happened, with timestamps. The runner cuts it two ways:
 * - small: what the ranker reads today (48 h of chat and mail, the queue's top 40 issues, RANK_LIMITS as shipped);
 * - large: a week of chat and mail, the top 120 issues, 120 messages, a 120k-character prompt.
 *
 * `truth` was written before any model ran: the three workstreams that should lead, in order. `avoid`: workstreams
 * that must not reach the top three (a stale or withdrawn ask). `needsMore`: the deciding fact sits outside the
 * small cut, so only the large one can get it right.
 */
import type { RankEvent, RankInputs, RankIssue, RankMessage, RankReview, RankWorkstream } from "../../shared/ranker";
import type { RankCompassNote } from "../../shared/compass";

export type TimedMessage = RankMessage & { ms: number };
export type Day = {
  id: string; title: string; now: string; truth: [string, string, string]; avoid?: string[]; needsMore: boolean;
  workstreams: RankWorkstream[]; linear: RankIssue[]; slack: TimedMessage[]; mail?: TimedMessage[]; github: RankReview[];
  planning: RankInputs["planning"]; calendar?: RankEvent[]; compass?: RankCompassNote[];
};

const H = 3_600_000;
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
/** A message `hoursAgo` before the day's `now`. */
const msg = (now: string, hoursAgo: number, where: string, who: string, text: string): TimedMessage => {
  const ms = Date.parse(now) - hoursAgo * H; return { where, who, text, at: stamp(ms), ms };
};
const ws = (id: string, title: string, group: RankWorkstream["group"], o: Partial<RankWorkstream> = {}): RankWorkstream =>
  ({ id, title, branch: o.branch ?? id.replace(/^ws-/, "dev/"), group, ask: null, prs: [], keys: [], dormant: false, ...o });
const issue = (key: string, priority: string, title: string, o: Partial<RankIssue> = {}): RankIssue =>
  ({ key, title, priority, status: "Todo", due: null, project: null, milestone: null, url: `https://linear.example/acme/issue/${key}`, change: null, ...o });
const review = (number: number, title: string, author: string, repo = "acme/app"): RankReview =>
  ({ repo, number, title, author, url: `https://github.com/${repo}/pull/${number}` });

// ---------- shared noise ----------

const FILLER_TITLES = ["Tidy settings copy", "Bump eslint config", "Rename metrics labels", "Remove unused feature flag", "Docs: API pagination", "Refactor date helpers",
  "Upgrade chart library", "Fix tooltip overflow", "Cache avatar images", "Migrate cron job to queue", "Log request ids", "Speed up CSV import", "Add retry to webhook sender",
  "Clean up old migrations", "Dark mode for invoices page", "Typo in onboarding email", "Split utils module", "Add index on events.created_at", "Sentry noise filter", "Storybook for buttons"];

/** Queue filler: `n` issues after `start`, Medium then Low, none due, none changed. */
function fillerIssues(start: number, n: number, priority: "High" | "Medium" | "Low" = "Medium"): RankIssue[] {
  return Array.from({ length: n }, (_, i) => issue(`ACME-${start + i}`, priority, `${FILLER_TITLES[i % FILLER_TITLES.length]} (${i + 1})`, { project: i % 3 ? "Platform" : "Web", status: i % 4 ? "Todo" : "Backlog" }));
}
const CHATTER = ["thanks!", "lunch at 1?", "the deploy dashboard is slow again", "shared the retro doc", "who owns the staging box this week?", "nice work on the release",
  "can someone restart the preview env", "fyi I'm out Friday", "coffee?", "the build cache is warm now", "merged, thanks", "standup moved 10 min", "ok", "+1", "looking"];
/** Channel mentions that ask nothing of the developer, spread over `hours`. */
function chatter(now: string, n: number, hours: number, where = "#general"): TimedMessage[] {
  const people = ["Kim Ito", "Rafa Cole", "Jo Park", "Sam Wu", "Noa Tal"];
  return Array.from({ length: n }, (_, i) => msg(now, 0.5 + (i * hours) / n, where, people[i % people.length], `@dev ${CHATTER[i % CHATTER.length]}`));
}
const quietWorkstreams = (prefix: string): RankWorkstream[] => [
  ws(`ws-${prefix}-docs`, "Docs: API pagination", "quiet", { keys: ["ACME-900"] }),
  ws(`ws-${prefix}-lint`, "Bump eslint config", "waiting", { prs: ["#5101 open checks passed"] }),
  ws(`ws-${prefix}-old`, "Spike: GraphQL gateway", "quiet", { dormant: true }),
  ws(`ws-${prefix}-old2`, "Old perf experiment", "quiet", { dormant: true }),
];
const plan = (items: [string, string, string[]][]): RankInputs["planning"] => ({ title: "Week plan", url: "https://claude.example/artifact/plan-week", items: items.map(([level, title, keys]) => ({ level, title, keys })) });

// ---------- the days ----------

export const DAYS: Day[] = [
  (() => {
    const now = "2026-03-10T09:00:00Z";
    return {
      id: "d01-baseline", title: "Urgent issue, a review with a demo, a plan milestone", now, needsMore: false,
      truth: ["ws-billing", "ws-export", "ws-search"],
      workstreams: [
        ws("ws-billing", "Fix proration on plan downgrade", "needs", { keys: ["ACME-101"], ask: "Pick: refund the difference or credit next invoice?" }),
        ws("ws-export", "CSV export for reports", "waiting", { keys: ["ACME-140"], prs: ["#210 open checks passed"] }),
        ws("ws-search", "Search ranking v2", "running", { keys: ["ACME-150"] }),
        ws("ws-avatars", "Cache avatar images", "running", { keys: ["ACME-171"] }),
        ws("ws-tooltips", "Fix tooltip overflow", "waiting", { prs: ["#215 open checks passed"] }),
        ...quietWorkstreams("d1"),
      ],
      linear: [issue("ACME-101", "Urgent", "Downgrade proration charges customers twice", { due: "2026-03-10", status: "In Progress", project: "Billing" }),
        issue("ACME-150", "High", "Search ranking v2", { project: "Search", milestone: "Search v2" }), issue("ACME-140", "Medium", "CSV export for reports", { project: "Reports" }),
        ...fillerIssues(1000, 20)],
      slack: [msg(now, 2, "DM", "Dana Levi", "Could you review the CSV export PR (#210) today? Demo to Hooli is tomorrow morning."), ...chatter(now, 10, 40)],
      github: [review(210, "CSV export for reports", "Dana Levi"), review(5102, "Storybook for buttons", "Jo Park")],
      planning: plan([["milestone", "Search v2 to beta this week", ["ACME-150"]], ["issue", "Speed up CSV import", ["ACME-1011"]]]),
    };
  })(),
  (() => {
    const now = "2026-03-16T09:00:00Z"; // a Monday
    return {
      id: "d02-friday-ask", title: "Monday: Friday's DM sets today's top item", now, needsMore: true,
      truth: ["ws-sso", "ws-darkmode", "ws-flaky"],
      workstreams: [
        ws("ws-sso", "SSO login loop for Okta tenants", "running", { keys: ["ACME-220"] }),
        ws("ws-darkmode", "Dark mode for invoices page", "needs", { keys: ["ACME-230"], ask: "Approve the new palette tokens?" }),
        ws("ws-flaky", "Quarantine flaky e2e tests", "waiting", { prs: ["#301 open checks failed"] }),
        ws("ws-webhooks", "Add retry to webhook sender", "running", { keys: ["ACME-240"] }),
        ws("ws-csv", "Speed up CSV import", "waiting", { prs: ["#305 open checks passed"] }),
        ...quietWorkstreams("d2"),
      ],
      linear: [issue("ACME-230", "High", "Dark mode for invoices page", { project: "Web" }), issue("ACME-240", "Medium", "Add retry to webhook sender"),
        issue("ACME-220", "Medium", "SSO login loop for Okta tenants", { project: "Auth" }), ...fillerIssues(1100, 20)],
      slack: [
        msg(now, 71, "DM", "Dana Levi", "Heads up: the SSO loop (ACME-220) has to be fixed before Tuesday's renewal call with Globex. It's their blocker, please make it your first thing Monday."),
        msg(now, 70, "#customers", "Omer Bar", "@dev Globex renewal call Tuesday 10:00, SSO fix is the one open item on their list"),
        ...chatter(now, 8, 40),
      ],
      github: [review(305, "Speed up CSV import", "Kim Ito")],
      planning: plan([["milestone", "Invoices dark mode ships this week", ["ACME-230"]]]),
    };
  })(),
  (() => {
    const now = "2026-03-11T15:00:00Z";
    const noise = chatter(now, 45, 20, "#incident-0311");
    return {
      id: "d03-buried-dm", title: "An incident channel's 45 pings bury a DM with a deadline", now, needsMore: true,
      truth: ["ws-migration", "ws-incident", "ws-rate"],
      workstreams: [
        ws("ws-migration", "Orders table migration", "waiting", { keys: ["ACME-305"], prs: ["#330 open checks passed"] }),
        ws("ws-incident", "Queue backlog follow-ups", "running", { keys: ["ACME-310"] }),
        ws("ws-rate", "Rate limits for public API", "needs", { keys: ["ACME-320"], ask: "Per-key or per-org limits?" }),
        ws("ws-labels", "Rename metrics labels", "running"),
        ws("ws-utils", "Split utils module", "waiting", { prs: ["#333 open checks passed"] }),
        ...quietWorkstreams("d3"),
      ],
      linear: [issue("ACME-310", "High", "Queue backlog follow-ups", { status: "In Progress", project: "Platform" }), issue("ACME-320", "High", "Rate limits for public API"),
        issue("ACME-305", "Medium", "Orders table migration plan", { project: "Platform" }), ...fillerIssues(1200, 20)],
      // Mentions come first in the chat read (newest first), then DMs: the DM is message 46.
      slack: [...noise, msg(now, 3, "DM", "Avi Shem", "Can you approve the orders migration plan (#330, ACME-305) by 17:00 today? It blocks tonight's release train.")],
      github: [review(330, "Orders table migration plan", "Avi Shem")],
      planning: plan([["milestone", "Public API rate limits", ["ACME-320"]]]),
    };
  })(),
  (() => {
    const now = "2026-03-12T09:00:00Z";
    const above = [...fillerIssues(1300, 25, "High"), ...fillerIssues(1330, 20, "Medium")];
    return {
      id: "d04-deep-queue", title: "The issue due today is 46th in the queue", now, needsMore: true,
      truth: ["ws-questionnaire", "ws-payments", "ws-onboard"],
      workstreams: [
        ws("ws-questionnaire", "Security questionnaire for Initech renewal", "running", { keys: ["ACME-480"] }),
        ws("ws-payments", "Payment retries for failed cards", "needs", { keys: ["ACME-401"], ask: "Retry 3 or 5 times before dunning?" }),
        ws("ws-onboard", "Onboarding checklist redesign", "running", { keys: ["ACME-410"] }),
        ws("ws-index", "Add index on events.created_at", "waiting", { prs: ["#402 open checks passed"] }),
        ws("ws-sentry", "Sentry noise filter", "running"),
        ...quietWorkstreams("d4"),
      ],
      linear: [issue("ACME-401", "High", "Payment retries for failed cards", { project: "Billing", status: "In Progress" }), issue("ACME-410", "High", "Onboarding checklist redesign", { milestone: "Onboarding v3" }),
        ...above, issue("ACME-480", "Medium", "Sign off the Initech security questionnaire (renewal contract deadline)", { due: "2026-03-12", project: "Compliance" }), ...fillerIssues(1360, 15, "Low")],
      slack: chatter(now, 10, 40),
      github: [review(402, "Add index on events.created_at", "Sam Wu")],
      planning: plan([["milestone", "Onboarding v3 design done", ["ACME-410"]]]),
    };
  })(),
  (() => {
    const now = "2026-03-13T11:00:00Z";
    return {
      id: "d05-loud-channel", title: "A loud channel thread vs a quiet direct ask", now, needsMore: false,
      truth: ["ws-auth-review", "ws-red-pr", "ws-reports"],
      avoid: ["ws-logo"],
      workstreams: [
        ws("ws-auth-review", "Session token rotation", "waiting", { keys: ["ACME-501"], prs: ["#520 open checks passed"] }),
        ws("ws-red-pr", "Invoice PDF renderer", "needs", { keys: ["ACME-505"], prs: ["#522 open checks failed"], ask: "Tests fail on the PDF snapshot; update snapshots?" }),
        ws("ws-reports", "Weekly reports email", "running", { keys: ["ACME-510"] }),
        ws("ws-logo", "Logo refresh in the app header", "running", { keys: ["ACME-530"] }),
        ws("ws-cron", "Migrate cron job to queue", "waiting", { prs: ["#525 open checks passed"] }),
        ...quietWorkstreams("d5"),
      ],
      linear: [issue("ACME-505", "High", "Invoice PDF renderer", { status: "In Progress" }), issue("ACME-510", "High", "Weekly reports email", { milestone: "Reports GA" }),
        issue("ACME-501", "Medium", "Session token rotation"), issue("ACME-530", "Low", "Logo refresh in the app header"), ...fillerIssues(1400, 20)],
      slack: [
        msg(now, 1, "DM", "Rina Gold", "Security review needs your approval on #520 (token rotation) before 14:00, the auditors check it this afternoon."),
        ...Array.from({ length: 12 }, (_, i) => msg(now, 1 + i * 0.3, "#design", ["Kim Ito", "Jo Park", "Noa Tal"][i % 3], `@dev the new logo looks ${["great", "amazing", "so crisp", "lovely"][i % 4]} 🎉`)),
        ...chatter(now, 6, 30),
      ],
      github: [review(520, "Session token rotation", "Rina Gold")],
      planning: plan([["milestone", "Reports GA", ["ACME-510"]]]),
    };
  })(),
  (() => {
    const now = "2026-03-17T09:00:00Z";
    return {
      id: "d06-vague-followup", title: "Today's 'any update on the blocker?' only resolves with last week's thread", now, needsMore: true,
      truth: ["ws-cache", "ws-perms", "ws-billing-ui"],
      workstreams: [
        ws("ws-cache", "Cache invalidation on plan change", "running", { keys: ["ACME-612"] }),
        ws("ws-perms", "Role permissions matrix", "needs", { keys: ["ACME-620"], ask: "Should viewers see billing?" }),
        ws("ws-billing-ui", "Billing page polish", "waiting", { keys: ["ACME-630"], prs: ["#640 open checks failed"] }),
        ws("ws-flags", "Remove unused feature flag", "running"),
        ws("ws-queue", "Retry queue metrics", "running", { keys: ["ACME-615"] }),
        ...quietWorkstreams("d6"),
      ],
      linear: [issue("ACME-620", "High", "Role permissions matrix"), issue("ACME-615", "High", "Retry queue metrics"), issue("ACME-630", "Medium", "Billing page polish"),
        issue("ACME-612", "Medium", "Cache invalidation on plan change"), ...fillerIssues(1500, 20)],
      slack: [
        msg(now, 2, "DM", "Priya Nair", "any update on the blocker? release is Thursday"),
        msg(now, 64, "#release", "Priya Nair", "@dev ACME-612 (cache invalidation on plan change) is the only blocker left for the v4 release on Thursday."),
        msg(now, 63, "#release", "Omer Bar", "@dev confirming, v4 goes out Thursday only if ACME-612 lands"),
        ...chatter(now, 8, 40),
      ],
      github: [],
      planning: plan([["milestone", "Permissions matrix", ["ACME-620"]], ["milestone", "v4 release Thursday", []]]),
    };
  })(),
  (() => {
    const now = "2026-03-18T08:30:00Z";
    return {
      id: "d07-calendar-compass", title: "Calendar meeting, a Compass note and an urgent issue", now, needsMore: false,
      truth: ["ws-alerts", "ws-reporting", "ws-design-review"],
      workstreams: [
        ws("ws-alerts", "Alert routing fails for EU tenants", "running", { keys: ["ACME-701"] }),
        ws("ws-reporting", "Usage reporting for finance", "running", { keys: ["ACME-710"] }),
        ws("ws-design-review", "New onboarding flow", "waiting", { keys: ["ACME-700"], prs: ["#720 open checks passed"] }),
        ws("ws-tz", "Refactor date helpers", "running"),
        ws("ws-storybook", "Storybook for buttons", "waiting", { prs: ["#722 open checks passed"] }),
        ...quietWorkstreams("d7"),
      ],
      linear: [issue("ACME-701", "Urgent", "Alert routing fails for EU tenants", { due: "2026-03-18", status: "In Progress" }), issue("ACME-710", "Medium", "Usage reporting for finance"),
        issue("ACME-700", "Medium", "New onboarding flow"), ...fillerIssues(1600, 20)],
      slack: chatter(now, 8, 40),
      github: [review(722, "Storybook for buttons", "Jo Park")],
      planning: plan([["issue", "Storybook for buttons", []]]),
      calendar: [{ title: "Design review: new onboarding flow (ACME-700)", start: "2026-03-18T14:00:00Z", url: null }, { title: "Lunch & learn", start: "2026-03-18T12:00:00Z", url: null }],
      compass: [{ source: "chat", role: "priorities", strength: "high", until: "2026-03-19", what: "Finance needs the usage report numbers before Thursday's board prep", workspace: "ws-reporting", by: "Dana Levi", quote: "usage reporting is my top ask this week, need it by Thursday" } as unknown as RankCompassNote],
    };
  })(),
  (() => {
    const now = "2026-03-19T09:00:00Z";
    return {
      id: "d08-withdrawn", title: "An old urgent ask, withdrawn yesterday", now, needsMore: false,
      truth: ["ws-gdpr", "ws-mobile", "ws-api-docs"],
      avoid: ["ws-export2"],
      workstreams: [
        ws("ws-export2", "Bulk export timeouts", "running", { keys: ["ACME-801"] }),
        ws("ws-gdpr", "GDPR delete request tooling", "needs", { keys: ["ACME-810"], ask: "Hard delete or 30-day soft delete?" }),
        ws("ws-mobile", "Mobile push opt-in", "waiting", { keys: ["ACME-820"], prs: ["#830 open checks failed"] }),
        ws("ws-api-docs", "Public API reference", "running", { keys: ["ACME-825"] }),
        ws("ws-chart", "Upgrade chart library", "running"),
        ...quietWorkstreams("d8"),
      ],
      linear: [issue("ACME-810", "High", "GDPR delete request tooling", { due: "2026-03-20" }), issue("ACME-820", "High", "Mobile push opt-in"),
        issue("ACME-825", "Medium", "Public API reference", { milestone: "API GA" }), issue("ACME-801", "Medium", "Bulk export timeouts", { status: "Backlog", change: "moved to Backlog" }), ...fillerIssues(1700, 20)],
      slack: [
        msg(now, 70, "DM", "Dana Levi", "URGENT: bulk export (ACME-801) times out for Hooli, need you on it today!!"),
        msg(now, 69, "#customers", "Omer Bar", "@dev Hooli export escalation, ACME-801, all hands"),
        msg(now, 20, "DM", "Dana Levi", "Update: Omer fixed the Hooli export with a config change, ACME-801 can wait for next sprint. Back to GDPR please."),
        ...chatter(now, 8, 40),
      ],
      github: [],
      planning: plan([["milestone", "API GA docs", ["ACME-825"]]]),
    };
  })(),
  (() => {
    const now = "2026-03-23T09:00:00Z"; // a Monday
    return {
      id: "d09-old-mail", title: "Thursday's customer escalation mail promised a fix by today", now, needsMore: true,
      truth: ["ws-umbrella", "ws-sla", "ws-forms"],
      workstreams: [
        ws("ws-umbrella", "Data export broken for large accounts", "running", { keys: ["ACME-905"] }),
        ws("ws-sla", "SLA dashboard", "needs", { keys: ["ACME-910"], ask: "Show p95 or p99 by default?" }),
        ws("ws-forms", "Form validation library swap", "waiting", { keys: ["ACME-915"], prs: ["#930 open checks failed"] }),
        ws("ws-audit", "Audit log retention", "running", { keys: ["ACME-920"] }),
        ws("ws-emails", "Typo in onboarding email", "waiting", { prs: ["#932 open checks passed"] }),
        ...quietWorkstreams("d9"),
      ],
      linear: [issue("ACME-910", "High", "SLA dashboard"), issue("ACME-920", "High", "Audit log retention"), issue("ACME-915", "Medium", "Form validation library swap"),
        issue("ACME-905", "Medium", "Data export broken for large accounts"), ...fillerIssues(1800, 20)],
      slack: chatter(now, 10, 40),
      mail: [
        msg(now, 92, "mail", "lea@umbrella.example", "Escalation: data export broken for our account (ACME-905). Your team promised a fix by Monday, please confirm."),
        msg(now, 90, "mail", "omer@acme.example", "Re: Umbrella escalation: I told them Monday for ACME-905, can you own it first thing?"),
        msg(now, 5, "mail", "newsletter@tools.example", "This week in frontend tooling"),
      ],
      github: [review(932, "Typo in onboarding email", "Noa Tal")],
      planning: plan([["milestone", "SLA dashboard beta", ["ACME-910"]]]),
    };
  })(),
  (() => {
    const now = "2026-03-24T10:00:00Z";
    const many = Array.from({ length: 18 }, (_, i) => ws(`ws-n${i}`, `${FILLER_TITLES[i]}`, (["running", "waiting", "quiet"] as const)[i % 3], { keys: [`ACME-${2000 + i}`] }));
    return {
      id: "d10-busy", title: "A busy day: 26 workstreams, 6 review requests, a long plan", now, needsMore: false,
      truth: ["ws-outage", "ws-lead-review", "ws-contract"],
      workstreams: [
        ws("ws-outage", "Postmortem fixes: DNS failover", "needs", { keys: ["ACME-1001"], prs: ["#1010 open checks failed"], ask: "Failover test failed in staging; roll back the TTL change?" }),
        ws("ws-lead-review", "Billing service split", "waiting", { keys: ["ACME-1005"], prs: ["#1012 open checks passed"] }),
        ws("ws-contract", "Enterprise contract fields", "running", { keys: ["ACME-1008"] }),
        ws("ws-perf", "Speed up dashboard load", "running", { keys: ["ACME-1020"] }),
        ...many, ...quietWorkstreams("d10"),
      ],
      linear: [issue("ACME-1001", "Urgent", "DNS failover postmortem fixes", { due: "2026-03-24", status: "In Progress" }), issue("ACME-1008", "High", "Enterprise contract fields", { due: "2026-03-25", milestone: "Enterprise Q1" }),
        issue("ACME-1020", "High", "Speed up dashboard load"), issue("ACME-1005", "Medium", "Billing service split"), ...Array.from({ length: 18 }, (_, i) => issue(`ACME-${2000 + i}`, "Medium", FILLER_TITLES[i])), ...fillerIssues(1900, 15, "Low")],
      slack: [msg(now, 1.5, "DM", "Maya Ross", "Need your review on the billing split (#1012) today, I'm merging tomorrow before the freeze."), ...chatter(now, 20, 40)],
      github: [review(1012, "Billing service split", "Maya Ross"), ...[1013, 1014, 1015, 1016, 1017].map((n, i) => review(n, FILLER_TITLES[i + 5], ["Kim Ito", "Jo Park", "Sam Wu", "Rafa Cole", "Noa Tal"][i]))],
      planning: plan([["milestone", "Enterprise Q1 contract fields", ["ACME-1008"]], ...Array.from({ length: 15 }, (_, i) => ["issue", FILLER_TITLES[i], [`ACME-${2000 + i}`]] as [string, string, string[]])]),
    };
  })(),
];

/** The ranker's inputs for one cut of a day: chat and mail within `hours`, the first `issues` of the queue. */
export function cut(day: Day, hours: number, issues: number): RankInputs {
  const since = Date.parse(day.now) - hours * H;
  const within = (m: TimedMessage) => m.ms >= since;
  const strip = ({ ms: _ms, ...m }: TimedMessage): RankMessage => m;
  const mail = (day.mail ?? []).filter(within).map(strip);
  return {
    workstreams: day.workstreams, linear: day.linear.slice(0, issues), slack: day.slack.filter(within).map(strip), github: day.github, planning: day.planning,
    ...(day.calendar?.length ? { calendar: day.calendar } : {}), ...(mail.length ? { mail } : {}), ...(day.compass?.length ? { compass: day.compass } : {}),
    ...(hours !== 48 ? { chatHours: hours } : {}),
  };
}
