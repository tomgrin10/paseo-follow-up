import type { ReactNode } from "react";
import { english, type Tr } from "../shared/i18n";
import { useText } from "./i18n";
import { useFeatureOn } from "./features";
import { useState } from "react";
import { useViewSync, useViewVersion } from "./view-store";
import { View } from "react-native";
import { Text } from "./text";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { openLink } from "./open-link";
import { GithubSignInLink } from "./github-signin";
import { DATA_ACCESS_URL } from "../shared/github-setup";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { reportDestinationRpc, setReportDestinationRpc } from "../shared/contracts";
import { Button, text, type Theme } from "./kit";
import { useOptimisticSetting } from "./optimistic-setting";
import { DisplaySections, LanguageAndKeys } from "./display";
import { ConnectionsCategory } from "./connections";
import { ReviewerSettings } from "./reviewers";
import { agentSettingsKey } from "./agents";
import { AgentsCategory, followKey } from "./agents-page";
import { ShippingSettings } from "./shipping";
import { Lined, MoreRow, RowsCard, SettingsSection, SubRow } from "./settings-rows";
import { briefSettingsKey, briefSourcesKey } from "./morning-brief-settings";
import type { SourcesView } from "../shared/brief-sources";
import { briefSummary, type BriefSettingsView } from "../shared/morning-brief";
import { PrStatsSettings } from "./pr-stats-settings";
import { IssueTriageSettings } from "./issue-triage-settings";
import { PrsSettings } from "./prs-entry";
import { NewWorkCategory, newActionsKey, newSettingsKey } from "./new-settings";
import { newWorkSummary, type SettingsView as NewSettingsView } from "../shared/new-settings";
import type { DispatchAction } from "../shared/dispatch";
import { UpdatesSections, useUpdates } from "./updates";
import { generalSummary } from "../shared/updates";
import { BackHeader, CategoryList } from "./settings-shell";
import { useOnboarding } from "./onboarding";
import { setupEntry, type SetupEntry } from "../shared/onboarding";
import { categoryOf, categoryTitle, followingSummary, type SettingsCategory } from "../shared/settings-nav";
import type { AgentSettingsView } from "../shared/agent-settings";
import { jobRow, jobsHeader } from "../shared/job-rows";
import { SettingsSearch } from "./settings-search";
import { SettingsHostBar } from "./settings-host";
import { SettingsFrame } from "./settings-page";
import { useSettingsPage } from "./settings-visit";
import { Halves } from "./settings-columns";

function PullRequestsCategory({ theme, compact, openConnections }: { theme: Theme; compact: boolean; openConnections: () => void }) {
  const tr = useText();
  return <Halves><>
    <GithubSignInLink open={openConnections} theme={theme} compact={compact} />
    <SettingsSection title={tr("settings.prsPage.title")} theme={theme} compact={compact}><RowsCard theme={theme}>
      <PrsSettings theme={theme} compact={compact} />
      <IssueTriageSettings theme={theme} compact={compact} />
    </RowsCard></SettingsSection>
    <ShippingSettings theme={theme} compact={compact} />
    </><>
    <SettingsSection title={tr("settings.reviewers.reviewerLists")} info={tr("settings.reviewers.whoAddReviewersAsksOnAPR")} theme={theme} compact={compact}><ReviewerSettings theme={theme} compact={compact} /></SettingsSection>
    <PrStatsSettings theme={theme} compact={compact} />
  </></Halves>;
}

/**
 * General: updates, keys, and help. Setup is the first thing on the page while it isn't finished, and one of
 * Help's rows after that.
 */
function GeneralCategory({ theme, compact, hosts, setup, openReport, hostLabel }: { theme: Theme; compact: boolean; /** Every host with Follow-up, with two or more. */ hosts: ReactNode; setup?: { entry: SetupEntry; open: () => void }; openReport?: () => void; hostLabel?: string }) {
  const tr = useText(); const look = { theme, compact };
  return <Halves><>
    {hosts}
    {setup?.entry.resume && <SettingsSection title={tr("settings.general.setup")} theme={theme} compact={compact}><RowsCard theme={theme}><SetupRow {...look} setup={setup} /></RowsCard></SettingsSection>}
    <UpdatesSections theme={theme} compact={compact} hostLabel={hostLabel} />
    <LanguageAndKeys theme={theme} compact={compact} />
    </>
    <SettingsSection title={tr("settings.general.help")} info={tr("settings.hints.undoLine")} theme={theme} compact={compact}><RowsCard theme={theme}>
      {setup && !setup.entry.resume && <SetupRow {...look} setup={setup} />}
      {openReport && <ReportRow {...look} openReport={openReport} />}
      {/* The welcome page's lines on what it changes (setup-says-what-it-changes, invariant 436) are in setup; this is the page that says all of it. */}
      <SubRow {...look} lead label={tr("settings.general.readsAndChanges")} hint={tr("settings.general.exactlyWhatItReadsAndWritesAnd")}>
        <Button {...look} icon="ExternalLink" title={tr("settings.general.read")} onPress={() => void openLink(DATA_ACCESS_URL).catch(() => undefined)} />
      </SubRow>
      <ReportsRow {...look} />
    </RowsCard></SettingsSection>
  </Halves>;
}

function SetupRow({ theme, compact, setup }: { theme: Theme; compact: boolean; setup: { entry: SetupEntry; open: () => void } }) {
  const look = { theme, compact };
  return <SubRow {...look} lead label={setup.entry.label} hint={setup.entry.hint}><Button {...look} kind={setup.entry.resume ? "primary" : "secondary"} title={setup.entry.action} onPress={setup.open} /></SubRow>;
}

const reportDestinationKey = ["follow-up", "report-destination"] as const;
/** Report a problem: its hint says where reports go, so local mode never promises a GitHub issue (invariant 470). */
function ReportRow({ openReport, theme, compact }: { openReport: () => void; theme: Theme; compact: boolean }) {
  const tr = useText();
  const read = useRpc(reportDestinationRpc);
  const v = useQuery({ queryKey: reportDestinationKey, queryFn: () => read({}) }).data;
  const to = v?.workspaceId && v.available ? v.title : null;
  return <SubRow theme={theme} compact={compact} lead label={tr("settings.help.reportAnIssue")} hint={!to ? tr("settings.hints.report") : tr("settings.hints.reportTo", { to })}><Button theme={theme} compact={compact} title={tr("settings.help.report")} onPress={openReport} /></SubRow>;
}
const GITHUB = "github";
/**
 * General → Help, its last fold (invariant 470): where Follow-up's reports go. GitHub issues by default; a followed workspace on
 * this host turns each report into a private task there for its main agent. set_report_destination sets it too.
 */
export function ReportsRow({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText(); const look = { theme, compact };
  const read = useRpc(reportDestinationRpc); const write = useRpc(setReportDestinationRpc); const cache = useQueryClient(); const toast = useToast();
  const query = useQuery({ queryKey: reportDestinationKey, queryFn: () => read({}) });
  const change = useOptimisticSetting({
    queryKey: reportDestinationKey, write: (workspaceId: string | null) => write({ workspaceId }),
    apply: (data: Awaited<ReturnType<typeof read>>, workspaceId: string | null) => ({ ...data, workspaceId, available: true, title: data.workspaces.find(w => w.id === workspaceId)?.title ?? null }),
    onSuccess: value => { toast.show(value.workspaceId ? tr("settings.developer.reportsGoTo", { workspace: value.title ?? tr("settings.developer.thatWorkspace") }) : tr("settings.developer.reportsGoToGitHubIssues"), { variant: "success" }); },
  });
  const v = query.data;
  if (!v) return null;
  const value = v.workspaceId && v.available ? v.workspaceId : GITHUB;
  const options = [{ value: GITHUB, label: tr("settings.developer.gitHubIssues") }, ...v.workspaces.map(w => ({ value: w.id, label: w.title }))];
  // The default's words first: Settings search indexes the first one.
  const hint = value === GITHUB ? tr("settings.developer.reportsBecomePublicIssuesAfterTheAgent") : tr("settings.developer.eachReportBecomesAPrivateTaskIn");
  // The closed fold says where they go. The picked workspace gone, reports are public again: said here, not only inside.
  const gone = !!v.workspaceId && !v.available;
  const title = gone ? tr("settings.developer.isnTFollowedAnyMoreSoReports", { workspace: v.title ?? tr("settings.developer.theWorkspaceYouPicked") })
    : v.workspaceId ? tr("settings.developer.goTo", { workspace: v.title ?? tr("settings.developer.thatWorkspace") }) : tr("settings.developer.keepHere");
  return <MoreRow {...look} id="general.reports" title={title} warn={gone} changed={v.workspaceId && !gone ? 1 : 0}>
    <Lined {...look} sub><SettingsSelect label={tr("settings.developer.sendFollowUpReportsTo")} hint={hint} value={value}
      options={options} onValueChange={next => change.mutate(next === GITHUB ? null : next)} /></Lined>
  </MoreRow>;
}

/** Agents' line says what the rows' header says (recommended or not); without the catalog, how many differ from defaults. */
function agentsSummary(agents: AgentSettingsView, changed: number, tr: Tr = english): string {
  if (agents.catalog?.providers.length && !agents.catalog.error) {
    const header = jobsHeader(agents.roles.map(r => jobRow(r, agents.catalog)), agents.catalog, false);
    if (header.action === "check") return tr("settings.agents.noProviderIsReady");
    // The same words as the rows' header, so the tab line and the card never disagree.
    return header.differ ? header.text.replace(/\.$/, "") : tr("settings.agents.allOnTheRecommendedModels");
  }
  return changed ? tr("settings.agents.ofChangedFromTheDefaults", { changed: changed, roleTotal: agents.roles.length }) : tr("settings.agents.everyAgentOnItsDefault");
}

/** Each category's one line, from data already loaded (never fetched for it). */
function useSummaries(): Partial<Record<SettingsCategory, string | null>> & { follow: string | null } {
  const tr = useText();
  // skipToken: subscribe to what's cached (re-rendering when it arrives) without ever fetching for the summary.
  const follow = useQuery({ queryKey: followKey, queryFn: skipToken }).data as Parameters<typeof followingSummary>[0] | undefined;
  const agents = useQuery({ queryKey: agentSettingsKey, queryFn: skipToken }).data as AgentSettingsView | undefined;
  const changed = agents?.roles.filter(r => !r.isDefault).length ?? 0;
  // General's line reads the updates view (local files, no npm request), so the phone list shows it before a drill-in.
  const compassOn = useFeatureOn("compass");
  const updates = useUpdates().data;
  const brief = useQuery({ queryKey: briefSettingsKey, queryFn: skipToken }).data as BriefSettingsView | undefined;
  const sources = useQuery({ queryKey: briefSourcesKey, queryFn: skipToken }).data as SourcesView | undefined;
  const newActions = useQuery({ queryKey: newActionsKey, queryFn: skipToken }).data as { actions: DispatchAction[] } | undefined;
  const newSettings = useQuery({ queryKey: newSettingsKey, queryFn: skipToken }).data as NewSettingsView | undefined;
  const following = follow ? followingSummary(follow) : null;
  return {
    // Agents' own line on its page: what is followed. Its list line adds the agents'.
    follow: following,
    general: updates ? generalSummary(updates) : null,
    // Pull requests (the reviewers id): the tab's blurb says what's there; reviewer lists alone would mislead.
    reviewers: null,
    agents: [following, agents ? agentsSummary(agents, changed, tr) : null].filter(Boolean).join(" · ") || null,
    // Compass off: the line says so, not when it would sweep.
    brief: !compassOn ? tr("settings.categories.off") : brief ? briefSummary(brief, Date.now(), sources?.line) : null,
    new: newWorkSummary(newActions?.actions ?? null, newSettings ?? null),
  };
}

/**
 * Follow-up's settings, in six pages (client/settings-page.tsx draws around them, client/settings-visit.ts knows which
 * is open). Only the open one mounts, so only its data loads.
 */
export function FollowSettings({ theme, layout, host, openSetup, openReport, openUsage, settingsCopy, page, visit }: PluginSurfaceProps & { openSetup?: (resume?: boolean) => void; openReport?: () => void; openUsage?: () => void;
  /** This copy's key in the settings registry (client/settings-host.tsx): names the host with two hosts or more. */
  settingsCopy?: string;
  /** What a link's address says: the page it opens, and which press it was (client/settings-screens.ts). */
  page?: string; visit?: string }) {
  const compact = layout.compact;
  // The category comes from device storage on every render, so the first paint is the localStorage cache and the
  // device document takes over when it loads, never the default in between.
  useViewSync(); useViewVersion();
  const { category, list, fresh, pick, toList } = useSettingsPage(categoryOf(page), visit);
  const summaries = useSummaries();
  // "Set up Follow-up again" leads General, the first category: what it says depends on where setup stands.
  const onboarding = useOnboarding();
  const entry = setupEntry(onboarding.data);
  const setup = openSetup ? { entry, open: () => openSetup(entry.resume) } : undefined;
  // Agents' card header says its half already; that half, and General's and Connections' lines, are for the phone's list.
  const line = category === "agents" ? summaries.follow : summaries[category];
  const open = compact && list ? null : category;
  // settings-name-their-host (invariant 453): with two hosts or more, General's hosts, and on every page what differs.
  const hostBar = settingsCopy !== undefined ? <SettingsHostBar own={settingsCopy} host={host} category={open} theme={theme} compact={compact} /> : null;
  const content = category === "general" ? <GeneralCategory theme={theme} compact={compact} setup={setup} openReport={openReport} hosts={hostBar} hostLabel={host ? host.label.trim() || host.id : undefined} />
    // Pull requests (the id is Reviewers' from before 2.9): the PR page, how PRs ship, reviewer lists and stats.
    : category === "reviewers" ? <PullRequestsCategory theme={theme} compact={compact} openConnections={() => pick("brief")} />
    : category === "agents" ? <AgentsCategory theme={theme} compact={compact} openUsage={openUsage} />
    : category === "brief" ? <ConnectionsCategory theme={theme} compact={compact} />
    : category === "new" ? <NewWorkCategory theme={theme} compact={compact} />
    : <DisplaySections theme={theme} compact={compact} />;
  return <SettingsSearch theme={theme} compact={compact} category={open} open={pick} fresh={fresh}
    frame={parts => <SettingsFrame {...parts} theme={theme} compact={compact} category={category} list={list} line={line && category !== "general" && category !== "brief" ? line : null} onPick={pick} />}>
    {compact && !list && <BackHeader title={categoryTitle(category)} onBack={toList} theme={theme} />}
    {open !== "general" && hostBar}
    {open ? content : <CategoryList summaries={summaries} theme={theme} onOpen={pick} />}
  </SettingsSearch>;
}
