import test from "node:test";
import assert from "node:assert/strict";
import type { z } from "zod";
import { AGENT_TOOLS, READ_ONLY_TOOLS, TOOL_INPUT, type AgentTool } from "../server/agent-actions";
import { NOT_A_SETTING, SETTINGS, startsOf } from "../server/setting-rules";
import { actOption, ON_A_CARD, type CardWorld } from "../server/card-acts";
import { DISPLAY_KEYS } from "../shared/display";
import { FEATURES } from "../shared/features.mjs";
import type { PrWorkflowConfig } from "../shared/workflows";

// a-setting-that-starts-something-takes-a-press: every tool, field and direction is sorted. Invented data only.

const fieldsOf = (tool: AgentTool) => tool === "set_display" ? [...DISPLAY_KEYS] : Object.keys((TOOL_INPUT[tool] as unknown as { shape: Record<string, z.ZodType> }).shape).filter(k => !["planId", "confirm"].includes(k));

test("a new tool that changes something is sorted: a setting with its fields, or why it is none", () => {
  const all = [...Object.keys(SETTINGS), ...Object.keys(NOT_A_SETTING), ...READ_ONLY_TOOLS];
  assert.deepEqual(AGENT_TOOLS.filter(t => !all.includes(t)), [], "put it in SETTINGS with a rule for each field, or in NOT_A_SETTING with why (server/setting-rules.ts)");
  assert.deepEqual(all.filter((t, i) => all.indexOf(t) !== i), [], "sorted once");
  assert.deepEqual(all.filter(t => !(AGENT_TOOLS as readonly string[]).includes(t)), [], "a tool that is gone");
});

test("a new field of a settings tool is sorted: at once, or what starts happening", () => {
  for (const [tool, s] of Object.entries(SETTINGS)) assert.deepEqual(Object.keys(s.fields).sort(), fieldsOf(tool as AgentTool).sort(), `${tool}: say in its fields what starts happening, or null when it can be set back and nothing more happens by itself`);
  assert.match(startsOf("set_feature", { id: "prs", brand_new: 1 }, { features: [] }, world())[0]!, /brand new/, "one that isn't sorted takes the press");
});

const flow = (id: string, name: string, more: object = {}) => ({ id, name, ship: "auto", mergeMethod: "squash", review: "team", reviewComments: "fix", reviewFix: { kind: "builtin" }, ...more });
const config = { version: 2, workflows: [flow("team", "Team"), flow("solo", "Solo", { review: "none", reviewComments: "reply" })], rule: { own: "team", other: "team" }, repos: { "acme/web": { workflow: "solo" } } } as unknown as PrWorkflowConfig;
const world = (): CardWorld => ({ state: { version: 1, workspaces: [{ id: "w1", title: "Refunds", enable_tracking: true, enable_auto_sends: false, obligations: [], questions: [], prs: [] }] } as never, rows: [], now: 0, timeZone: "Europe/Lisbon", workflows: { config, logins: ["dana"] } });

const follow = { enable_follow_every: false, enable_auto_sends_default: false, activeWindowDays: 7, maxAutoSends: 3, archive_review: null, workspaces: [{ id: "w1", title: "Refunds", enable_tracking: false, enable_auto_sends: false }, { id: "w2", title: "Menu", enable_tracking: true, enable_auto_sends: true }] };
/** What is saved for each role, as the tools read it beside the rows. */
const savedOf = (roles: object[]) => Object.fromEntries(roles.map(r => { const { role, ...own } = r as { role: string }; return [role, Object.fromEntries(Object.entries(own).filter(([, v]) => v !== null))]; }));
const withSaved = <T extends { roles: object[] }>(view: T) => ({ ...view, saved: savedOf(view.roles) });
const agents = withSaved({ roles: [{ role: "about", provider: "claude", model: "m-1", thinking: null, mode: null, dailyCap: 40, maxPromptChars: 9000, cadenceMinutes: null }, { role: "recovery", provider: "claude", model: "m-1", thinking: null, mode: "plan", same: false }, { role: "overseer", provider: "claude", model: "m-1", thinking: "high", mode: "plan", same: false }, { role: "ranker", provider: "claude", model: "m-1", thinking: null, mode: null, same: false, dailyCap: 9, maxPromptChars: 9000, cadenceMinutes: 60 }], agentMessagesPerHour: 12,
  landedCloses: { dryRun: true, settleHours: 6, releaseSources: [] }, turnDispositions: { dryRun: true }, taskUpdates: { dryRun: true }, outdatedAsks: { dryRun: true }, wait: { enable_wait: false }, outsideRuns: { enabled: false } });
const loose = { ...agents, landedCloses: { ...agents.landedCloses, dryRun: false }, turnDispositions: { dryRun: false }, taskUpdates: { dryRun: false }, outdatedAsks: { dryRun: false }, wait: { enable_wait: true }, outsideRuns: { enabled: true } };
const stats = { settings: { repos: { "acme/app": { enable_stats: false, windowDays: 90, team: { kind: "everyone" }, ignore: [] }, "acme/web": { enable_stats: true, windowDays: 90, team: { kind: "everyone" }, ignore: [] }, "acme/docs": { enable_stats: true, windowDays: 30, team: { kind: "everyone" }, ignore: [] } }, slice: 0.05, clock: "calendar", hours: null, timeZone: null, weekStart: null, enable_stack_aware: true } };
const source = { id: "s-plan1", label: "Team plan", who: null, places: [{ id: "c-1" }], roles: ["plan"], instructions: "", enable_needs_you: false, enabled: true };
const rows = [{ id: "mcp:tracker", label: "Tracker", on: false }, { id: "gh", label: "GitHub", on: true }];
const inputs = { sources: rows, hosts: { endpoint: { url: "http://127.0.0.1:8" } } };
const plan = { mode: "off", link: "https://claude.ai/artifact/a-1", replaceWhenNewer: false }, queue = { states: ["started"], sweepAt: "07:00", timeZone: null, workdays: ["mon", "tue"], since: "read", chatHours: 24, calendarDays: 2 };
const compass = { settings: { sources: [source, { ...source, id: "s-off11", enabled: false }], instructions: "Weekly.", glossary: [{ words: "the menu" }, { words: "the till" }], expiry: { undatedDays: 7 }, routing: { suggestions: "off" }, cadence: "2h" }, plan, brief: { queue }, inputs };
const action = { id: "tidy", name: "Tidy", icon: "wrench", description: "", instructions: "Tidy up.", agent: { model: "m-1", mode: "plan" }, workspace: "worktree", branch: "title", follow: {}, appliesTo: ["issue"], hidden: false };
const display = Object.fromEntries(DISPLAY_KEYS.map(k => [k, undefined]));
const long = "word ".repeat(90);

/** [the change, what is set now]: what takes a press, and what is done at once. Both directions of everything that has two. */
type Way = [change: Record<string, unknown>, before?: unknown];
const WAYS: Partial<Record<AgentTool, { press: Way[]; now: Way[] }>> = {
  set_follow_settings: {
    press: [{ enable_follow_every: true }, { enable_auto_sends_default: true }, { activeWindowDays: 14 }, { maxAutoSends: 5 }, { archive_review: { day: "mon", hour: 9 } }, { workspace: { workspaceId: "w1", follow: true } }, { workspaces: [{ workspaceId: "w2", follow: false }, { workspaceId: "w1", enable_auto_sends: true }] }].map(c => [c, follow]),
    now: [[{ enable_follow_every: false }, { ...follow, enable_follow_every: true }], [{ enable_auto_sends_default: false }, { ...follow, enable_auto_sends_default: true }], [{ activeWindowDays: 3 }, follow], [{ maxAutoSends: 1 }, follow], [{ archive_review: null }, { ...follow, archive_review: { day: "mon", hour: 9 } }], [{ workspace: { workspaceId: "w2", follow: false } }, follow], [{ workspaces: [{ workspaceId: "w2", enable_auto_sends: false }] }, follow]] },
  set_auto_send: { press: [[{ workspace: "w1", value: true }], [{ workspace: "w1", value: true, task: "checks:1" }]], now: [[{ workspace: "w1", value: false }]] },
  track: { press: [[{ workspace: "w1" }]], now: [] }, clear_hold: { press: [[{ workspace: "w1" }]], now: [] },
  set_project_tracking: { press: [[{ projectId: "p1", enable_default_tracking: true }, { projects: [{ id: "p1", name: "app", enable_default_tracking: false }] }]], now: [[{ projectId: "p1", enable_default_tracking: false }, { projects: [{ id: "p1", name: "app", enable_default_tracking: true }] }]] },
  set_report_destination: { press: [[{ workspaceId: "w1" }, { workspaceId: null }], [{ workspaceId: null }, { workspaceId: "w1" }]], now: [] },
  set_wait_for_jobs: { press: [[{ enable_wait: true }, agents]], now: [[{ enable_wait: false }, loose]] },
  set_outside_runs: { press: [[{ progress: true }, agents]], now: [[{ progress: false }, loose]] },
  set_feature: { press: [[{ id: "prs", on: true }, { features: [{ id: "prs", label: "Pull requests", on: false }] }]], now: [[{ id: "prs", on: false }, { features: [{ id: "prs", label: "Pull requests", on: true }] }]] },
  set_question_mode: {
    press: [[{ mode: "keep-building" }, { mode: "work-around" }], [{ mode: "work-around" }, { mode: "stop" }], [{ secret_lifetime: "archive" }, { secret_lifetime: "30d" }]],
    now: [[{ mode: "stop" }, { mode: "work-around" }], [{ mode: "work-around" }, { mode: "keep-building" }], [{ secret_lifetime: "1d" }, { secret_lifetime: "7d" }], [{ still_needed_after: "30d" }, { still_needed_after: "14d" }], [{ still_needed_hide: "2w" }, {}]] },
  set_agent_setting: {
    press: [...[{ mode: "full" }, { same: true }, { dailyCap: 60 }, { maxPromptChars: 12000 }, { cadenceMinutes: 30 }, null].map((entry): Way => [{ role: entry && "same" in entry ? "recovery" : entry && "mode" in entry ? "overseer" : entry && "cadenceMinutes" in entry ? "ranker" : "about", entry }, agents]), [{ agent_messages_per_hour: 20 }, agents], [{ agent_messages_per_hour: null }, agents], [{ landed_closes: { dry_run: false } }, agents], [{ landed_closes: { settle_hours: 1 } }, agents], [{ landed_closes: { release_sources: [{ repo: "acme/app", kind: "tag" }] } }, agents], [{ turn_dispositions: { dry_run: false } }, agents], [{ task_updates: { dry_run: false } }, agents], [{ outdated_asks: { dry_run: false } }, agents], [{ outdated_asks: null }, agents]],
    now: [...[{ model: "m-2" }, { provider: "codex", model: "m-3", thinking: "low" }, { dailyCap: 10 }, { maxPromptChars: 5000 }, { cadenceMinutes: 90 }, { mode: "plan" }].map((entry): Way => [{ role: "mode" in entry ? "overseer" : "cadenceMinutes" in entry ? "ranker" : "about", entry }, agents]), [{ agent_messages_per_hour: 4 }, agents], [{ landed_closes: { dry_run: true } }, loose], [{ landed_closes: { settle_hours: 12 } }, agents], [{ landed_closes: null }, loose], [{ turn_dispositions: { dry_run: true } }, loose], [{ turn_dispositions: null }, loose], [{ task_updates: null }, loose], [{ outdated_asks: { dry_run: true } }, loose]] },
  use_host_settings: { press: [[{ host: "laptop" }, { hosts: [], differ: [], pending: null }]], now: [] },
  set_task_trigger: { press: [[{ workspaceId: "w1", obligationId: "o1", trigger: { event: "at", delayDays: 0 }, afterPrs: [] }], [{ workspaceId: "w1", obligationId: "o1", trigger: null, afterPrs: ["acme/app#12"] }], [{ workspaceId: "w1", obligationId: "o1", trigger: null, afterPrs: [] }]], now: [] },
  set_pr_workflow: {
    press: [{ repo: "acme/app", review: "none" }, { repo: "acme/app", reviewComments: "reply" }, { repo: "acme/app", workflow: "Solo" }, { rule: { own: "Solo" } }, { edit: { workflow: "Team", review: "none" } }, { repo: "acme/app", reviewFix: { kind: "command", command: "/tidy" } }, { define: { name: "Fast", reviewFix: { kind: "command", command: "/tidy" } } }, { delete: { workflow: "Solo" } }, { repo: "acme/app", mergeQueue: { kind: "none" } }, { repo: "acme/app", deploy: { project: "acme-shop" } }].map(c => [c, {}]),
    now: [{ repo: "acme/app", mergeMethod: "rebase" }, { repo: "acme/app", setting: "graphite" }, { default: "github" }, { repo: "acme/web", workflow: "Team" }, { repo: "acme/web", review: "team", reviewComments: "off" }, { edit: { workflow: "Team", name: "Crew" } }, { define: { name: "Fast", mergeMethod: "rebase" } }].map(c => [c, {}]) },
  set_pr_stats: { press: [[{ repo: "acme/app", enable: true }, stats], [{ repo: "acme/new", enable: true }, stats], [{ repo: "acme/web", enable: false, delete: true }, stats], [{ repo: "acme/docs", windowDays: 90 }, stats], [{ slice: 0.1 }, stats]], now: [[{ repo: "acme/web", enable: false }, stats], [{ repo: "acme/web", windowDays: 30 }, stats], [{ slice: 0.02 }, stats], [{ clock: "working", hours: null, timeZone: "Europe/Lisbon", weekStart: 1, enable_stack_aware: false }, stats], [{ repo: "acme/web", team: { kind: "people", logins: ["dana"] }, ignore: ["*bot"] }, stats]] },
  save_reviewers: { press: [], now: [[{ repo: "acme/app", reviewers: [{ login: "dana" }] }, { config: { repos: {}, defaults: [] } }], [{ repo: null, reviewers: [] }, { config: { repos: {}, defaults: [{ login: "lee" }] } }]] },
  set_pr_sections: { press: [[{ custom: [], prefs: {} }, { custom: [{ id: "mine", name: "Mine", filter: long }], prefs: {} }]], now: [[{ custom: [{ id: "mine", name: "Mine", filter: "author:dana" }], prefs: { mine: { folded: true } } }, { custom: [], prefs: {} }]] },
  set_brief_settings: { press: [{ chatHours: 48 }, { calendarDays: 5 }, { workdays: ["mon", "tue", "wed"] }, { workdays: null }].map(c => [c, { queue }]), now: [{ chatHours: 12 }, { calendarDays: 1 }, { workdays: ["mon"] }, { states: ["unstarted"], sweepAt: "08:30", timeZone: "Europe/Lisbon", since: "day" }].map(c => [c, { queue }]) },
  set_brief_plan: { press: [[{ mode: "compass" }, plan], [{ mode: "link" }, plan], [{ link: "https://claude.ai/artifact/b-2" }, plan], [{ replaceWhenNewer: true }, plan], [{ find: true }, plan]], now: [[{ mode: "off" }, { ...plan, mode: "link" }], [{ link: null }, plan], [{ replaceWhenNewer: false }, { ...plan, replaceWhenNewer: true }], [{ person: null, channels: [] }, plan]] },
  set_brief_sources: { press: [[{ on: { "mcp:tracker": true } }, inputs], [{ on: { gh: false, "mcp:tracker": true } }, inputs], [{ preview: "mcp:tracker" }, inputs], [{ endpoint: { url: "http://127.0.0.1:9" } }, inputs], [{ endpoint: null }, inputs]], now: [[{ on: { gh: false } }, inputs], [{ retry: "gh", check: true }, inputs]] },
  set_compass: {
    press: [{ source: { label: "Notes", places: [{ id: "c-2" }] } }, { source: { id: "s-off11", enabled: true } }, { source: { id: "s-plan1", places: [{ id: "c-2" }] } }, { source: { id: "s-plan1", who: { name: "Dana" } } }, { source: { id: "s-plan1", roles: ["asks"] } }, { remove: "s-plan1" }, { glossary: [] }, { glossary: [{ words: "the menu" }] }, { cadence: "1h" }, { plan: { mode: "compass" } }, { queue: { chatHours: 48 } }, { inputs: { on: { "mcp:tracker": true } } }, { inputs: { endpoint: null } }].map(c => [c, compass]),
    now: [{ source: { id: "s-plan1", enabled: false } }, { source: { id: "s-plan1", label: "Plan", instructions: "The top.", enable_needs_you: true } }, { glossary: [{ words: "the menu" }, { words: "the till" }, { words: "the shop" }] }, { instructions: "Daily." }, { expiry: { undatedDays: 3 } }, { routing: { suggestions: "new-only" } }, { cadence: "4h" }, { cadence: "off" }, { plan: { link: null } }, { queue: { chatHours: 12 } }, { inputs: { on: { gh: false } } }].map(c => [c, compass]) },
  set_display: { press: [...["enable_trust_bypass", "enable_brief_nudge", ...FEATURES.filter(f => f.store === "display" && f.gates.some(g => g.kind === "background")).map(f => f.field)].map((k): Way => [{ [k]: true }, { ...display, [k]: false }]), [{ enable_trust_bypass: true }, display], [{ issue_triage: { repos: ["acme/app", "acme/web"] } }, { ...display, issue_triage: { repos: ["acme/app"] } }]],
    now: [...["enable_trust_bypass", "enable_brief_nudge", "enable_overseer", "enable_ranker", "enable_slack"].map((k): Way => [{ [k]: false }, { ...display, [k]: true }]), [{ home_sort: "recent", enable_cards: true, language: "app", header_button_opens: "side" }, { ...display, enable_cards: false }], [{ issue_triage: { repos: ["acme/app"] } }, { ...display, issue_triage: { repos: ["acme/app", "acme/web"] } }]] },
  use_sidebar_view: { press: [], now: [[{ view: "follow-up" }], [{ view: "default" }]] },
  set_dispatch_actions: { press: [{ op: "delete", id: "tidy" }, { op: "reset", id: "tidy" }, { op: "reset-all" }, { op: "upsert", action: { ...action, agent: { model: "m-1", mode: "full" } } }, { op: "upsert", action: { ...action, id: "long", instructions: "Short." } }].map(change => [{ change }, { actions: [action, { ...action, id: "long", instructions: long }] }]), now: [{ op: "move", id: "tidy", to: 0 }, { op: "hide", id: "tidy", hidden: true }, { op: "upsert", action: { ...action, name: "Tidy up", agent: { model: "m-2", mode: "plan" } } }].map(change => [{ change }, { actions: [action] }]) },
  set_dispatch_settings: { press: [], now: [[{ rules: { ACME: "p1" }, bases: { p1: "main" }, noTeam: "ask" }, { rules: {}, bases: {}, noTeam: "last" }]] },
  telegram_act: { press: [[{ action: "questions", enable_questions: true }, { questions: false }], [{ action: "reactions", enable_reactions: true }, { reactions: false }], [{ action: "redaction", enable_redaction: false }, { redaction: { enable_redaction: true, rules: [] } }], [{ action: "redaction", rules: [] }, { redaction: { enable_redaction: true, rules: [{ find: "a", replace: "b" }] } }]], now: [[{ action: "questions", enable_questions: false }, { questions: true }], [{ action: "reactions", enable_reactions: false }, { reactions: true }], [{ action: "redaction", enable_redaction: true }, { redaction: { enable_redaction: false, rules: [] } }]] },
};

test("whatever lets more happen by itself takes a press, the other direction is done at once", () => {
  for (const tool of Object.keys(SETTINGS) as AgentTool[]) {
    const ways = WAYS[tool]; assert.ok(ways, `${tool}: put both directions here`);
    for (const [change, before] of ways.press) { const starts = startsOf(tool, change, before ?? null, world()); assert.ok(starts.length, `${tool} ${JSON.stringify(change).slice(0, 200)} takes a press`); for (const s of starts) assert.match(s, /^["A-Z].*\.$/s, `${tool}: a sentence`); }
    for (const [change, before] of ways.now) assert.deepEqual(startsOf(tool, change, before ?? null, world()), [], `${tool} ${JSON.stringify(change).slice(0, 200)} is done at once`);
    const seen = new Set([...ways.press, ...ways.now].flatMap(([c]) => Object.keys(c)));
    // Only `set_display`'s plain switches and views share one line, and a field that only names something needs none.
    if (tool !== "set_display") assert.deepEqual(Object.entries(SETTINGS[tool]!.fields).filter(([f, rule]) => rule !== null && !seen.has(f)).map(([f]) => f), [], `${tool}: a direction for each`);
  }
});

test("what is set now isn't known: a setting with two directions takes the press", () => {
  for (const [tool, change] of [["set_follow_settings", { maxAutoSends: 1 }], ["set_agent_setting", { role: "about", entry: { dailyCap: 1 } }], ["set_compass", { cadence: "4h" }], ["set_question_mode", { mode: "work-around" }], ["set_brief_settings", { chatHours: 1 }]] as const) assert.ok(startsOf(tool, change, null, world()).length, tool);
  assert.ok(startsOf("set_pr_workflow", { repo: "acme/app", mergeMethod: "rebase" }, {}, { ...world(), workflows: null }).length);
});

test("what is that way already starts nothing", () => {
  assert.deepEqual(startsOf("set_follow_settings", { enable_auto_sends_default: true, maxAutoSends: 3 }, { ...follow, enable_auto_sends_default: true }, world()), []);
  assert.deepEqual(startsOf("set_compass", { inputs: { on: { gh: true } } }, compass, world()), []);
});

test("an old value too long for the reply can't be set back from the chat, so it takes the press", () => {
  assert.match(startsOf("set_compass", { instructions: "Daily." }, { ...compass, settings: { ...compass.settings, instructions: long } }, world())[0]!, /too long/);
});

test("the card of every change says what, from what and what starts happening", () => {
  // A person's in Settings, or longer than a card.
  const none = new Set(['{"endpoint":{"url":"http://127.0.0.1:9"}}', '{"endpoint":null}', '{"inputs":{"endpoint":null}}']), lines: string[] = [];
  for (const tool of Object.keys(SETTINGS) as AgentTool[]) for (const [change, before] of [...WAYS[tool]!.press, ...WAYS[tool]!.now]) {
    const at = `${tool} ${JSON.stringify(change).slice(0, 150)}`, w = world(), b = before as Record<string, unknown>;
    if (tool === "clear_hold") w.state.workspaces[0]!.hold = "You stopped the repairs."; if (tool === "track" || tool === "set_auto_send") Object.assign(w.state.workspaces[0]!, tool === "track" ? { enable_tracking: false } : { enable_auto_sends: !change.value }); if (tool === "set_task_trigger") w.state.workspaces[0]!.obligations = [{ id: "o1", title: "Rename the menu", status: "waiting", trigger: { event: "merge", delayDays: 2 } } as never];
    if (tool === "use_host_settings") b.differ = [{ setting: "Home sort" }];
    const reply = tool === "set_display" || tool === "set_question_mode" ? { changes: Object.keys(change).map(k => k === "still_needed_hide" ? { key: "still_needed_hidden_until", from: null, to: "2026-12-07" } : { key: k, from: b[k], to: change[k] }) } : { change, before: before ?? null };
    const said = ON_A_CARD[tool]!.say(reply, tool === "set_display" ? { values: change } : change, w);
    if (none.has(JSON.stringify(change))) { assert.match(String(said), /in Follow-up's Settings/, at); continue; }
    if (typeof said === "string") { assert.match(said, /nothing left to do/, at); lines.push(`${at}: ${said}`); continue; }
    const option = actOption([{ ...said, detail: said.detail ?? "" }]);
    if (typeof option === "string") { assert.match(option, /more than its card can say/, at); lines.push(`${at}: ${option}`); continue; }
    const all = `${option.label} ${option.consequence ?? ""}`; lines.push(`${at}\n    ${option.label}\n    ${option.consequence ?? ""}`);
    assert.doesNotMatch(all, /undefined|\[object|not set \(now not set/, at);
    assert.doesNotMatch(all, /\b(?:there|it)\b/i, `${at}: a name, not "there" or "it"`);
    if (tool !== "set_pr_workflow") for (const s of startsOf(tool, change, before ?? null, w)) if (!/too long/.test(s)) assert.ok(all.includes(s), `${at}: says "${s}"`);
  }
  if (process.env.SHOW_CARDS) console.log(lines.join("\n"));
});

test("what a call doesn't name but changes is judged too, and what it leaves as it is never is", () => {
  const run = (role: string, entry: object) => startsOf("set_agent_setting", { role, entry }, agents, world());
  assert.deepEqual([run("overseer", { model: "m-2" }), run("recovery", { thinking: "low" }), run("about", { model: "m-2" }), run("ranker", { thinking: "low" })], [[], [], [], []], "the mode, the limits and whose settings it uses stay");
  assert.match(run("overseer", { provider: "codex", mode: "plan" }).join(), /^$/, "the same mode by name");
  const free = withSaved({ ...agents, roles: agents.roles.map(r => r.role === "overseer" ? { ...r, mode: "bypassPermissions" } : r) });
  assert.match(startsOf("set_agent_setting", { role: "overseer", entry: { provider: "codex" } }, free, world()).join(), /may do without asking then changes/, "another provider, its own mode");
  const codex = withSaved({ ...agents, roles: agents.roles.map(r => r.role === "overseer" ? { ...r, provider: "codex", mode: null } : r) });
  assert.match(startsOf("set_agent_setting", { role: "overseer", entry: { provider: "claude" } }, codex, world()).join(), /may do without asking then changes/, "no mode saved, and Claude's default lets it do more");
  // No mode of its own on either side: each provider has its own default for what it may do.
  const loose = (role: string, saved: object, entry: object) => startsOf("set_agent_setting", { role, entry }, { roles: [{ role }], saved: { [role]: saved }, catalog: null }, world()).join();
  assert.match(loose("overseer", { provider: "codex" }, { provider: "opencode" }), /may do without asking then changes/);
  assert.equal(loose("about", { provider: "codex" }, { provider: "opencode" }), "", "a job that only writes text has no permissions");
  // Copying another agent or not decides its permissions, either way.
  for (const role of ["recovery", "dispatch"]) assert.match(loose(role, {}, { same: false }), /its own permissions/, role);
  // An action of New: its mode is its own, else its provider's default, else New's agent's.
  const now = { actions: [action, { ...action, id: "bare", agent: null }] }, save = (id: string, agent: object | null) => startsOf("set_dispatch_actions", { change: { op: "upsert", action: { ...action, id, agent } } }, now, world());
  for (const [id, agent] of [["tidy", null], ["bare", { provider: "claude" }], ["bare", { mode: "full" }], ["tidy", { mode: "full" }]] as const) assert.match(save(id, agent).join(), /may do without asking then changes/, `${id} ${JSON.stringify(agent)}`);
  for (const [id, agent] of [["tidy", { model: "m-2" }], ["tidy", { thinking: "low" }], ["bare", { model: "m-2" }], ["bare", null], ["fresh", { provider: "claude" }], ["fresh", null]] as const) assert.deepEqual(save(id, agent), [], `${id} ${JSON.stringify(agent)}`);
});
