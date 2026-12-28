import { isJobRole } from "../shared/agent-settings";
import { andList, type DispatchAction } from "../shared/dispatch";
import { FEATURES, featureById } from "../shared/features.mjs";
import { changedValues, jsonSize, PLAN_CHANGES_MAX, VALUE_MAX } from "../shared/plan-change";
import { QUESTION_MODES } from "../shared/questions";
import { repoKey } from "../shared/reviewers";
import { SECRET_LIFETIMES } from "../shared/secret-requests";
import type { SetPrWorkflowInput } from "../shared/workflows";
import type { AgentTool } from "./agent-actions";
import type { CardWorld } from "./card-acts";
import { actionAfter, roleChange } from "./saved-parts";
import { workflowWords } from "./workflow-words";

/**
 * a-setting-that-starts-something-takes-a-press (docs/ai-roles.md#settings-on-their-word): which settings the Assistant
 * changes at once when the developer asks for it, and which always take their press on a card. What counts is whether more
 * can happen by itself afterwards, in either direction: turning a hold, a check or a limit off lets more happen too. So
 * does what can't be put back from the reply alone. Every field of every such tool has its rule here, and a new one that
 * has none fails tests/setting-rules.test.ts; until then it takes the press.
 */

/** What starts happening, as a sentence for the card, or null: it can be set back, and nothing more happens by itself. */
type Rule = null | string | ((to: any, was: any, view: View) => string | null);
/** A change and what is set now, both under the input's own field names. */
export type View = { to: Record<string, any>; from: Record<string, any>; /** How a sentence names a value, where its path is no words. */ name?(path: readonly string[]): string | null };
type Args = Record<string, any>;
export type Setting = {
  fields: Record<string, Rule>;
  /** The change beside what its read tool answers now. `before` is null when that couldn't be read. */
  view(change: Args, before: Args | null, world: CardWorld): View;
  /** For a tool whose fields only say something together. */
  whole?(change: Args, world: CardWorld): string[];
};

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Only what the change really changes, one level or more down. Undefined: nothing. */
function differs(to: unknown, was: unknown): unknown {
  if (!record(to)) return same(to, was) ? undefined : to;
  const out = Object.entries(to).flatMap(([k, v]) => { const d = differs(v, record(was) ? was[k] : undefined); return d === undefined ? [] : [[k, d] as const]; });
  return out.length ? Object.fromEntries(out) : undefined;
}
const named = (from: Args | null | undefined, keys: readonly string[]) => Object.fromEntries(keys.map(k => [k, from?.[k]]));
/** On lets something happen, off stops it. */
const on = (starts: string): Rule => to => to === true ? starts : null;
/** More of it lets more happen. One whose value now isn't known counts as more. */
const up = (starts: string): Rule => (to, was) => typeof to === "number" && typeof was === "number" && to <= was ? null : starts;
const down = (starts: string): Rule => (to, was) => typeof to === "number" && typeof was === "number" && to >= was ? null : starts;
/** Later in the list lets more happen. */
const later = (list: readonly string[], starts: string): Rule => (to, was) => list.includes(was) && list.indexOf(to) <= list.indexOf(was) ? null : starts;
const each = (rules: Record<string, Rule>): Rule => (to, was, view) => {
  const said = Object.entries(record(to) ? to : {}).flatMap(([k, v]) => { const s = ask(rules, k, v, record(was) ? was[k] : undefined, view); return s ? [s] : []; });
  return said.length ? [...new Set(said)].join(" ") : null;
};
function ask(rules: Record<string, Rule>, field: string, to: unknown, was: unknown, view: View): string | null {
  if (to === undefined) return null;
  const rule = rules[field];
  if (rule === undefined) return `What ${field.replace(/_/g, " ")} starts isn't known.`;
  return typeof rule === "function" ? differs(to, was) === undefined ? null : rule(to, was, view) : rule;
}

/** What is left of a path after its name, as words. */
const under = (path: readonly string[]) => path.length ? ` ${path.map(k => k.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()).join(" ")}` : "";
const plain = (view: Setting["view"], fields: Record<string, Rule>): Setting => ({ fields, view });
const from = (read: (before: Args, change: Args, world: CardWorld) => Args) => (change: Args, before: Args | null, world: CardWorld): View => ({ to: change, from: before ? read(before, change, world) : {} });
const titleOf = (world: CardWorld, id: unknown) => { const w = world.state.workspaces.find(w => w.id === id); return w ? `"${w.title}"` : "a workspace"; };

// ---------- the brief, its plan, its sources and Compass ----------

const DAYS = "Follow-up then reads your sources on more days.";
const queueRules: Record<string, Rule> = {
  states: null, sweepAt: null, timeZone: null, since: null,
  chatHours: up("Follow-up then reads more of your chats."), calendarDays: up("Follow-up then reads more of your calendar."),
  workdays: (to, was) => Array.isArray(to) && Array.isArray(was) && to.every(d => was.includes(d)) ? null : DAYS,
};
const PLAN_READ = "Follow-up then reads this week's plan by itself.";
const planRules: Record<string, Rule> = {
  mode: to => to === "off" ? null : PLAN_READ, link: to => to ? PLAN_READ : null, person: null, channels: null,
  replaceWhenNewer: on("A newer plan then replaces this one by itself."), find: PLAN_READ,
};
const inputRules: Record<string, Rule> = {
  on: (to: Record<string, boolean>, was, view) => { const ids = Object.keys(to).filter(id => to[id] && was?.[id] !== true); return ids.length ? `Follow-up then reads ${andList(ids.map(id => view.name?.(["on", id]) ?? id))} by itself.` : null; },
  retry: null, check: null, preview: "Follow-up then asks that source once, with a model.", endpoint: "Your sources are then read from another address.",
};
const inputsNow = (view: Args | null | undefined) => ({ on: Object.fromEntries(((view?.sources ?? []) as Args[]).map(r => [r.id, r.on])), endpoint: view?.hosts?.endpoint ?? null });
const inputName = (rows: unknown, id: string | undefined) => ((rows ?? []) as Args[]).find(r => r.id === id)?.label ?? null;
const sourceRules: Record<string, Rule> = {
  id: null, label: null, instructions: null, enable_needs_you: null, enabled: on("Follow-up then reads that source by itself."),
  who: "Follow-up then reads what other people write.", places: "Follow-up then reads other places by itself.", roles: "What Follow-up takes from that source by itself then changes.",
};
/** What decides an action's mode: its own, else its provider's default, else New's agent's. */
const modeOf = (agent: Args | null | undefined): string => agent?.mode ? `mode ${agent.mode}` : agent?.provider ? `default of ${agent.provider}` : "";
const CADENCE = ["off", "4h", "2h", "1h"];

// ---------- agents ----------

const MORE_RUNS = "That agent then runs more by itself.";
const MAY = "What that agent may do without asking then changes.";
const roleRules: Record<string, Rule> = {
  provider: null, model: null, thinking: null, renameWords: null, renameChars: null,
  mode: MAY, same: to => to === true ? "That agent then runs with another one's settings, the permissions too." : "That agent then runs with its own permissions, not the ones of the agent it copied.",
  dailyCap: up(MORE_RUNS), maxPromptChars: up("That agent is then sent more at once."), cadenceMinutes: down(MORE_RUNS),
};
/** With no mode of its own before and after, another provider's default decides what the agent may do. A job that only writes text has none. */
const ownDefault = (to: Args, was: Args | undefined) => to.provider !== undefined && differs(to.provider, was?.provider) !== undefined && !to.mode && !was?.mode && !(was && isJobRole(was.role)) ? MAY : null;
const LANDED = "Follow-up then closes tasks by itself.", SAID = "Follow-up then says to agents by itself what was only logged before.";
const FOLLOWS = "Follow-up then follows it.", SENDS = "Follow-up then sends its repairs to agents by itself.";
const rowRules: Record<string, Rule> = { workspaceId: null, follow: on(FOLLOWS), enable_auto_sends: on(SENDS) };
/** Every workspace the change names, by its id: `workspace` and `workspaces` are one thing. */
const rowsRule: Rule = (to: Args, was: Args, view) => {
  const said = Object.entries(to).flatMap(([id, row]) => { const s = each(rowRules)!, t = typeof s === "function" ? s(row, was?.[id], view) : null; return t ? [t.replace(/\bit\b|\bits\b/, w => w === "its" ? `${view.name?.(["workspaces", id]) ?? id}'s` : view.name?.(["workspaces", id]) ?? id)] : []; });
  return said.length ? said.length > 3 ? `Follow-up then follows ${said.length} workspaces or sends their repairs by itself.` : said.join(" ") : null;
};

const WAKES = "That task's agent is then told by itself when to go on.";
const READS_MORE = "Follow-up then reads more from GitHub by itself.";
const background = new Map(FEATURES.filter(f => f.store === "display" && f.gates.some(g => g.kind === "background")).map(f => [f.field, on(`"${f.label}" then works by itself.`)] as const));
const GONE = "That can't be put back from the chat.";

/** Every tool that changes a setting, with a rule for each of its fields. */
export const SETTINGS: Partial<Record<AgentTool, Setting>> = {
  set_follow_settings: {
    fields: {
      enable_follow_every: on("Follow-up then follows every new workspace by itself."), enable_auto_sends_default: on("Follow-up then sends repairs to the agents of new workspaces by itself."),
      activeWindowDays: up("Follow-up then keeps sending repairs in workspaces you left for longer."), maxAutoSends: up("More agents then run at once by themselves."),
      archive_review: to => to ? "An agent then looks every week for workspaces to archive." : null, workspace: null, workspaces: rowsRule,
    },
    view: ({ workspace, workspaces, ...change }, before) => {
      const rows = (before?.workspaces ?? []) as Args[], asked = [...workspace ? [workspace] : [], ...workspaces ?? []] as Args[];
      const by = (pick: (id: string) => Args) => asked.length ? { workspaces: Object.fromEntries(asked.map(a => [a.workspaceId, pick(a.workspaceId)])) } : {};
      return { to: { ...change, ...by(id => Object.assign({}, ...asked.filter(a => a.workspaceId === id).map(({ workspaceId: _id, ...a }) => a))) },
        from: before ? { ...before, ...by(id => { const r = rows.find(r => r.id === id); return r ? { follow: r.enable_tracking, enable_auto_sends: r.enable_auto_sends } : {}; }) } : {},
        name: ([field, id]) => field === "workspaces" ? `"${rows.find(r => r.id === id)?.title ?? id}"` : null };
    },
  },
  set_auto_send: plain((change, _before, world) => ({ to: { value: change.value }, from: change.task ? {} : { value: world.state.workspaces.find(w => w.id === change.workspace)?.enable_auto_sends }, name: () => `sending repairs by itself in ${titleOf(world, change.workspace)}${change.task ? ` for ${change.task}` : ""}` }), { workspace: null, task: null, value: on(SENDS.replace("its repairs", "repairs")) }),
  track: plain((change, _before, world) => ({ to: { workspace: change.workspace }, from: {}, name: () => `following ${titleOf(world, change.workspace)}` }), { workspace: "Follow-up then keeps track of that workspace." }),
  clear_hold: plain((change, _before, world) => ({ to: { workspace: change.workspace }, from: {}, name: () => `the hold on ${titleOf(world, change.workspace)}` }), { workspace: "Follow-up then sends repairs in that workspace by itself again." }),
  set_project_tracking: plain((change, before) => { const p = ((before?.projects ?? []) as Args[]).find(p => p.id === change.projectId); return { to: { enable_default_tracking: change.enable_default_tracking }, from: { enable_default_tracking: p?.enable_default_tracking }, name: () => `following new workspaces of ${p?.name ?? "a project"}` }; },
    { projectId: null, enable_default_tracking: on("Follow-up then follows that project's new workspaces by itself.") }),
  set_report_destination: plain((change, before) => { const title = (id: unknown) => id ? ((before?.workspaces ?? []) as Args[]).find(w => w.id === id)?.title ?? id : "GitHub"; return { to: { workspaceId: title(change.workspaceId) }, from: { workspaceId: before ? title(before.workspaceId) : undefined }, name: () => "where Follow-up's reports go" }; },
    { workspaceId: "Reports then go to another place by themselves." }),
  set_wait_for_jobs: plain((change, before) => ({ to: change, from: { enable_wait: before?.wait?.enable_wait }, name: () => "waiting for background jobs" }), { enable_wait: on("Agents then wait for their background jobs and go on by themselves.") }),
  set_outside_runs: plain((change, before) => ({ to: change, from: { progress: before?.outsideRuns?.enabled }, name: () => "showing Progress runs" }), { progress: on("Follow-up then reads the Progress plugin's runs by itself.") }),
  set_feature: plain((change, before) => { const f = ((before?.features ?? []) as Args[]).find(f => f.id === change.id); return { to: change, from: { ...change, on: f?.on } }; }, { id: null, on: (to, _was, view) => to === true ? `"${featureById(view.to.id)?.label ?? view.to.id}" then works by itself.` : null }),
  set_question_mode: plain((change, before) => ({ to: change, from: before ?? {} }), {
    mode: later(QUESTION_MODES, "Agents then go on with more while a question waits for you."), secret_lifetime: later(SECRET_LIFETIMES, "Secrets you attach are then kept for longer."),
    still_needed_after: null, still_needed_hide: null,
  }),
  set_agent_setting: plain((change, before) => {
    const { role, entry, ...rest } = change, now = ((before?.roles ?? []) as Args[]).find(r => r.role === role), landed = before?.landedCloses;
    // The role as it will run and as it is saved, so what goes along with the change (another provider's mode) is judged and said too.
    const moved = entry !== undefined && now && before?.saved ? roleChange(role, entry, before) : null, none = moved && !Object.keys(moved.is).length;
    return { to: { ...rest, ...(entry === undefined || none ? {} : { entry: entry && moved ? moved.is : entry }) }, name: path => path[0] === "entry" ? path[1] === "same" ? `the ${role} agent on another agent's settings` : `${role}${under(path.slice(1))}` : null, from: before ? {
      entry: moved ? { ...now, ...moved.was } : now, agent_messages_per_hour: before.agentMessagesPerHour, landed_closes: landed && { dry_run: landed.dryRun, settle_hours: landed.settleHours, release_sources: landed.releaseSources },
      turn_dispositions: before.turnDispositions && { dry_run: before.turnDispositions.dryRun }, task_updates: before.taskUpdates && { dry_run: before.taskUpdates.dryRun }, outdated_asks: before.outdatedAsks && { dry_run: before.outdatedAsks.dryRun } } : {} };
  }, {
    role: null, entry: (to, was, view) => to === null ? "That agent then runs with the defaults, which may allow more." : [ownDefault(to, was), (each(roleRules) as (...a: unknown[]) => string | null)(to, was, view)].filter(Boolean).join(" ") || null,
    agent_messages_per_hour: up("Agents then write to a main agent more often before Follow-up says so."),
    landed_closes: (to, was, view) => to === null ? null : (each({ dry_run: v => v === false ? LANDED : null, settle_hours: down("Follow-up then closes tasks sooner by itself."), release_sources: "Follow-up then reads those releases and closes tasks on them by itself." }) as (...a: unknown[]) => string | null)(to, was, view),
    turn_dispositions: to => to?.dry_run === false ? SAID : null, task_updates: to => to?.dry_run === false ? SAID : null,
    outdated_asks: to => to?.dry_run === false || to === null ? "Follow-up then closes outdated asks by itself." : null,
  }),
  use_host_settings: plain((change, before) => ({ to: change, from: { host: before?.pending?.host }, name: () => "the host whose settings every host takes" }), { host: "Every setting of that host then counts on all of them." }),
  set_task_trigger: plain((change, _before, world) => {
    const w = world.state.workspaces.find(w => w.id === change.workspaceId), o = w?.obligations.find(o => o.id === change.obligationId) as Args | undefined, t = o?.trigger;
    return { to: { trigger: change.trigger ?? null, afterPrs: change.afterPrs ?? [] }, from: o ? { trigger: t ? { event: t.event, delayDays: t.delayDays, ...(t.at ? { at: t.at } : {}) } : null, afterPrs: o.afterPrs ?? [] } : {}, name: ([field, ...more]) => `${field === "trigger" ? "when" : "which pull requests"} the task "${o?.title ?? change.obligationId}" waits for${more.length ? `,${under(more)}` : ""}` };
  }, { workspaceId: null, obligationId: null, expectedRevision: null, trigger: WAKES, afterPrs: WAKES }),
  set_pr_workflow: {
    fields: Object.fromEntries(["repo", "workflow", "define", "edit", "delete", "rule", "setting", "mergeMethod", "reviewFix", "reviewComments", "review", "default", "deploy", "mergeQueue"].map(f => [f, null])),
    view: change => ({ to: change, from: change }),
    whole: (change, world) => {
      const { shown: _shown, ...to } = change, said = world.workflows ? workflowWords(to as SetPrWorkflowInput, world.workflows) : "How pull requests ship couldn't be read just now.";
      // One that can't be done says so itself when it runs.
      return typeof said === "string" ? world.workflows ? [] : [said] : said?.starts ?? [];
    },
  },
  set_pr_stats: plain((change, before) => {
    const { repo, ...to } = change, own = repo ? Object.entries((before?.settings?.repos ?? {}) as Record<string, Args>).find(([r]) => repoKey(r) === repoKey(repo))?.[1] : null;
    return { to, from: before ? { ...before.settings, enable: own?.enable_stats ?? false, delete: false, ...named(own, ["windowDays", "team", "ignore"]) } : {}, name: path => repo && ["enable", "delete", "windowDays", "team", "ignore"].includes(path[0]!) ? `${path[0] === "enable" ? "statistics" : path[0] === "delete" ? "deleting the statistics" : path[0] === "windowDays" ? "days of statistics" : `statistics${under(path)}`} for ${repo}` : null };
  }, { repo: null, enable: on(READS_MORE), delete: on(`Those statistics are then deleted. ${GONE}`), windowDays: up(READS_MORE), slice: up(READS_MORE), team: null, ignore: null, clock: null, hours: null, timeZone: null, weekStart: null, enable_stack_aware: null }),
  save_reviewers: plain(from((before, change) => ({ repo: change.repo, reviewers: change.repo ? before.config?.repos?.[String(change.repo).toLowerCase()] ?? null : before.config?.defaults ?? [] })), { repo: null, reviewers: null }),
  set_pr_sections: plain((change, before) => ({ to: change, from: before ?? {} }), { custom: null, prefs: null }),
  set_brief_settings: plain(from(before => before.queue ?? {}), queueRules),
  set_brief_plan: plain((change, before) => ({ to: change, from: { person: null, channels: [], ...before?.plan ?? before }, name: path => `the plan's${under(path)}` }), planRules),
  set_brief_sources: plain((change, before) => ({ to: change, from: before ? inputsNow(before) : {}, name: ([f, id]) => f === "on" ? inputName(before?.sources, id) : null }), inputRules),
  set_compass: plain((change, before) => {
    const now = before?.settings ?? {}, sources = (now.sources ?? []) as Args[], rows = before?.inputs?.sources;
    return { to: change, from: before ? { ...now, source: sources.find(s => s.id === change.source?.id), plan: { person: null, channels: [], ...before.plan }, queue: before.brief?.queue, inputs: inputsNow(before.inputs) } : {}, name: path => { const at = path.indexOf("on"); return at >= 0 ? inputName(rows, path[at + 1]) : null; } };
  }, {
    source: (to, was, view) => was ? (each(sourceRules) as (...a: unknown[]) => string | null)(to, was, view) : "Follow-up then reads that source by itself.",
    remove: `That source is then gone from Compass. ${GONE}`, instructions: null, expiry: null, routing: null,
    glossary: (to: unknown[], was) => Array.isArray(was) && to.length > 0 && to.length >= was.length ? null : `Words are then gone from the list. ${GONE}`,
    cadence: later(CADENCE, "Follow-up then reads your sources more often by itself."), plan: each(planRules), queue: each(queueRules), inputs: each(inputRules),
  }),
  set_display: plain((change, before) => ({ to: change, from: before ?? {} }), {
    ...Object.fromEntries(["enable_header_button", "enable_follow_up_sidebar_row", "enable_composer_pill", "enable_inbox", "enable_inbox_pr_closed", "home_sort", "sidebar_sort", "home_active", "sidebar_active", "home_view", "home_detail_fraction", "catch_up_rail_fraction", "prs_pane_fraction", "review_pane_fraction", "view_index_fraction", "search_shortcut", "new_shortcut", "enable_new_sidebar_row", "enable_catch_up_sidebar_row", "enable_prs_sidebar_row", "sidebar_rows", "prs_files_view", "view_choices", "open_workspace_on", "header_button_opens", "enable_dock_beside_chat", "enable_cards", "enable_chat_questions", "enable_chat_cards", "enable_workspace_view_beta", "language", "notices_seen", "showSidebar", "sidebar_view_request"].map(k => [k, null])),
    enable_trust_bypass: on("Follow-up then approves what agents with full access ask for, without you."), enable_brief_nudge: on("Agents that stop without saying what they need are then asked by themselves."),
    ...Object.fromEntries(background),
    // No repository named is every one.
    issue_triage: (to, was) => { const now = to?.repos ?? was?.repos ?? [], had = was?.repos; return had && (now.length ? !had.length || now.every((r: string) => had.includes(r)) : !had.length) ? null : "Follow-up then reads the issues of more repositories."; },
  }),
  use_sidebar_view: plain(change => ({ to: { view: change.view ?? "follow-up" }, from: {} }), { view: null }),
  set_dispatch_actions: plain(({ change }, before) => {
    const now = ((before?.actions ?? []) as Args[]).find(a => a.id === (change?.action?.id ?? change?.id));
    // A new one that nobody ran yet starts nothing. An agent named in part keeps the rest of the one it has.
    const to = change?.op === "upsert" ? { ...change, action: actionAfter(now as DispatchAction | undefined, change.action) } : change;
    return { to: { change: to }, from: { change: change?.op === "upsert" ? { op: "upsert", action: now ?? (before ? { ...Object.fromEntries(Object.keys(change.action).map(k => [k, null])) } : undefined) } : change?.op === "hide" ? { ...change, hidden: now?.hidden } : undefined }, name: path => `the action "${now?.name ?? change?.action?.name ?? "of New"}",${under(path.slice(2))}` };
  }, { change: (to, was) => to?.op === "move" || to?.op === "hide" ? null : to?.op === "upsert" ? modeOf(to.action?.agent) !== modeOf(was?.action?.agent) && (to.action?.agent?.mode || was?.action?.name) ? "What an agent started with that action may do without asking then changes." : null : `What was changed is then gone. ${GONE}` }),
  set_dispatch_settings: plain((change, before) => ({ to: change, from: before ?? {} }), { rules: null, bases: null, noTeam: null }),
  telegram_act: plain(({ action, ...change }, before) => ({ to: change, from: before ? { enable_redaction: before.redaction?.enable_redaction, rules: before.redaction?.rules, enable_reactions: before.reactions, enable_questions: before.questions } : {}, name: ([f]) => `Telegram's ${f === "rules" ? "redaction rules" : f!.replace("enable_", "")}` }), {
    action: null, secret_file: null, who: null, enable_redaction: to => to === false ? "What goes to Telegram is then sent as written." : null, rules: "What is cut out of messages to Telegram then changes.",
    enable_reactions: on("Follow-up then reacts to your messages on Telegram by itself."), enable_questions: on("Follow-up then sends every open question to Telegram by itself."),
  }),
};
/** Whom a chat line answers, and its secrets, are a person's: these keep the places they have. */
export const isSetting = (tool: AgentTool, args: Args): boolean => !!SETTINGS[tool] && !(tool === "telegram_act" && ["connect", "unpair", "disconnect"].includes(args.action));

/** Why each other tool that changes something has no rule here. */
export const NOT_A_SETTING: Partial<Record<AgentTool, string>> = {
  ...Object.fromEntries((["merge", "enable_merge_when_ready", "disable_merge_when_ready", "pr_batch", "pr_reply", "pr_review", "pr_resolve", "decide_issue", "archive_finished", "archive_review_act", "dispatch_undo", "report_issue", "report_send", "telegram_send", "slack_send"] as const).map(t => [t, "One act, under the rules for merging, posting, closing and archiving (server/held-acts.ts)."])),
  ...Object.fromEntries((["start_workspace", "dispatch", "pr_send_to_agent", "make_main_agent", "add_reviewers", "send_repairs", "retry_batch", "add_repair", "rerun_checks", "overseer_start", "overseer_restart", "overseer_ask", "run_recovery", "ask_context", "question_action", "answer_question", "reply_item", "brief_action", "queue_action", "card_action", "compass_note", "ai_rename", "retry_job", "retry_move", "read_compass", "rerank_priorities", "regenerate_day", "sweep_queue", "refresh", "check_updates"] as const).map(t => [t, "One act, over once it ran."])),
  ...Object.fromEntries((["read", "sign_off", "snooze", "snooze_workspace", "set_finish_flags", "set_priorities", "inbox_act", "dismiss_question", "dismiss_item", "waive_task", "reopen_task", "keep_or_drop_task", "mark_important", "pin_workspace", "pr_viewed", "set_workspace_spec", "set_linked_items", "set_onboarding"] as const).map(t => [t, "It tidies the list or a workspace."])),
  ...Object.fromEntries((["slack_act", "set_updates", "install_update", "install_recommended", "set_up_send_to_paseo", "turn_on_paseo_tools", "request_secrets", "alert_action"] as const).map(t => [t, "It has its own place where the developer presses."])),
};

export const TOO_LONG = "What is set now is too long to be put back from the chat.";
/** What a change starts, each a sentence: a setting with one always takes the developer's press. None: done at once when they asked. */
export function startsOf(tool: AgentTool, change: Args, before: Args | null, world: CardWorld): string[] {
  const setting = SETTINGS[tool];
  if (!setting) return ["What it starts isn't known."];
  const view = setting.view(change, before, world), out = setting.whole?.(change, world) ?? [];
  for (const [field, to] of Object.entries(view.to)) { const s = ask(setting.fields, field, to, view.from[field], view); if (s) out.push(s); }
  // The reply has to hold every old value whole.
  const was = Object.entries(view.to).flatMap(([field, to]) => { const d = differs(to, view.from[field]); return d === undefined || view.from[field] === undefined ? [] : changedValues(cut(view.from[field], d), d); });
  if (was.length > PLAN_CHANGES_MAX || was.some(c => jsonSize(c.before) > VALUE_MAX)) out.push(TOO_LONG);
  return [...new Set(out)];
}
/** The same parts of what is set now as the change has. */
const cut = (was: unknown, like: unknown): unknown => record(like) && record(was) ? Object.fromEntries(Object.keys(like).map(k => [k, cut(was[k], like[k])])) : was;
