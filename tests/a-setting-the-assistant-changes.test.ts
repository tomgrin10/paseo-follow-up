import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AgentActions, type AgentActionDeps, type AgentTool } from "../server/agent-actions";
import { AgentSettingsStore } from "../server/agent-settings";
import type { CardWorld } from "../server/card-acts";
import type { CardActsDeps } from "../server/card-runner";
import { PrWorkflowStore } from "../server/pr-workflow";
import type { SettingGate } from "../server/setting-gate";
import { TheirWord, type TurnNow } from "../server/their-word-gate";
import { saveWorkflow } from "../server/workflow-words";
import { capturedWrites, noteWrite, unnotedWrites } from "../server/write-notes";
import { roleSummary, type SavedRole } from "../shared/agent-settings";
import { answerMessage, isOpen, type Question } from "../shared/questions";
import { workflowFor } from "../shared/workflows";
import { workspace } from "./fixtures";
import { heldFixture, NOW } from "./support/held-plans";
import { tempDir, testStore } from "./support/store-temp-dir";

// a-setting-that-starts-something-takes-a-press: the real tools, the stores they save to, the chat that is read, the card
// and its press. Invented data only.

const ACTION = { id: "tidy", name: "Tidy", icon: "wrench", description: "", instructions: "Tidy up.", agent: { model: "m-1", mode: "plan" }, workspace: "worktree", branch: "title", follow: { goalFromSource: false, specFromArtifact: false, askWhenPlanReady: false }, appliesTo: ["issue"], hidden: false };
type Line = { user?: string; assistant?: string; turn?: string };
type Reply = { ran?: boolean; card?: string; why?: string; next?: string; changed?: { at: string; before: unknown; after: unknown }[] };
async function assistant(t: Parameters<typeof heldFixture>[0] & Parameters<typeof tempDir>[0]) {
  const f = await heldFixture(t), dir = await tempDir(t, "assistant-settings-"), ME = f.parts.assistant, logins = ["dana"];
  const agents = testStore(AgentSettingsStore, dir), flows = testStore(PrWorkflowStore, dir, { gtInstalled: async () => false, signedIn: async () => false, initialised: async () => false });
  await f.parts.store.mutate(s => { s.workspaces.push(workspace({ id: "w1", title: "Refunds", enable_tracking: true, enable_auto_sends: false } as never)); });
  const display = { revision: 1, values: { home_sort: "priority", enable_trust_bypass: false } as Record<string, unknown> };
  const w = { chat: [] as Line[], turn: { id: "t2", at: null } as TurnNow, unread: false, between: null as null | (() => Promise<unknown>), calls: [] as string[] };
  const view = async () => ({ roles: Object.values(await agents.all()).map(r => ({ ...r, summary: roleSummary(r) })), agentMessagesPerHour: await agents.agentMessagesPerHour(), saved: (await agents.load()).file.roles });
  const rpc = { validate: async (_m: string, input: unknown) => input, call: async (method: string, input: any) => {
    if (method === "follow.agent-settings") return view();
    if (method === "follow.pr-workflow") return {};
    if (method === "follow.dispatch-actions") return { actions: [ACTION] };
    w.calls.push(method); await w.between?.(); w.between = null;
    if (method === "follow.set-agent-setting") { if (input.role) await agents.save(input.role, input.entry as SavedRole | null, true); if (input.agent_messages_per_hour !== undefined) await agents.setAgentMessagesPerHour(input.agent_messages_per_hour); return view(); }
    if (method === "follow.set-pr-workflow") return flows.mutate(c => saveWorkflow(c, input, logins, true));
    throw new Error(`no ${method} here`);
  } };
  const world = async (): Promise<CardWorld> => ({ state: await f.parts.store.snapshot(), rows: [], now: NOW, timeZone: "Europe/Lisbon", workflows: { config: await flows.read(), logins } });
  const entries = () => w.chat.map((l, i) => ({ seqStart: i, timestamp: new Date(NOW - 60_000 + i).toISOString(), turnId: l.turn ?? "t2", item: l.user !== undefined ? { type: "user_message", text: l.user, messageId: `m${i}` } : { type: "assistant_message", text: l.assistant } }));
  const word = new TheirWord({ directory: dir, applies: async c => c === ME, read: async (_, limit) => { if (w.unread) throw new Error("Timeout"); const all = entries(); return { entries: all.slice(-limit), start: all.length <= limit }; }, turn: () => w.turn,
    sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, known: async () => ({ workspaces: [], prs: [] }), holder: async () => (await f.parts.store.snapshot()).assistant!, store: f.parts.store, mode: async () => "work-around", over: async () => new Map(), now: () => NOW });
  const deps = { now: () => NOW, store: f.parts.store, inbox: { noteAction: async () => undefined }, engine: { activate: async (id: string) => (await f.parts.store.snapshot()).workspaces.find(x => x.id === id)! }, prActions: {}, rpc,
    display: { read: async () => ({ revision: String(display.revision), values: { ...display.values } }), write: async (revision: string, values: Record<string, unknown>) => { assert.equal(revision, String(display.revision)); display.values = values; display.revision++; return {}; } } } as unknown as AgentActionDeps;
  const gate: SettingGate = { applies: c => word.applies(c), said: c => word.wrote(c), world, card: (caller, tool, args, why) => f.parts.acts.ask(caller, tool, args, why, "work-around") };
  const mine = new AgentActions({ ...deps, settings: gate }), pressed = new AgentActions(deps);
  const dry: CardActsDeps["dry"] = (tool, args, carries) => pressed.dry(ME, tool as AgentTool, args, carries), d = (f.parts.acts as unknown as { d: object }).d;
  for (const [k, value] of Object.entries({ dry, world })) Object.defineProperty(d, k, { value, configurable: true });
  /** The tool as an agent calls it: the dry run, then its confirm. */
  const set = async (tool: AgentTool, args: Record<string, unknown>, caller = ME) => { const { planId } = await mine.run(caller, tool, args) as { planId?: string }; return (planId ? await mine.run(caller, tool, { ...args, confirm: true, planId }) : null) as Reply; };
  const cards = async () => (await f.questions()).filter(isOpen) as Question[];
  const about = async () => (await agents.all()).about;
  return { f, w, agents, flows, display, mine, set, cards, about, logins, ME, press: async (id: string, letter = "A") => { await f.press(id, letter, undefined, undefined, [], { starts: (await f.question(id)).acts?.map(a => `do:${String((a as { id: string }).id).slice(0, 8)}`).join(","), whole: true } as never); await f.settle(); } };
}

test("asked for just now: done at once, no card, and the reply has the old value from the write itself", async t => {
  const a = await assistant(t);
  await a.agents.save("about", { model: "m-1" });
  a.w.chat = [{ user: "Use m-2 for the summaries." }];
  // Another place saves in between: what the reply says is what this save replaced.
  a.w.between = () => unnotedWrites(() => a.agents.save("about", { model: "m-9" }));
  const out = await a.set("set_agent_setting", { role: "about", entry: { model: "m-2" } });
  assert.deepEqual([out.changed, (await a.about()).model], [[{ at: "roles.about.model", before: "m-9", after: "m-2" }], "m-2"]);
  assert.match(out.next!, /what it is now and what it was before/);
  assert.deepEqual((await a.set("set_display", { values: { home_sort: "recent" } })).changed, [{ at: "home_sort", before: "priority", after: "recent" }, { at: "sidebar_sort", before: "priority", after: "recent" }]);
  assert.deepEqual((await a.set("set_pr_workflow", { repo: "acme/app", mergeMethod: "rebase" })).ran, undefined);
  assert.deepEqual(await a.cards(), []);
});

test("one that starts something is a card although they asked, nothing is done before the press, and the press does it once", async t => {
  const a = await assistant(t);
  a.w.chat = [{ user: "Let agents merge in acme/app and turn auto-approve on, please." }];
  const flow = await a.set("set_pr_workflow", { repo: "acme/app", review: "none" }), alone = async () => { const c = await a.flows.read(); return workflowFor(c, "acme/app", a.logins).workflow.review; };
  assert.equal(flow.ran, false); assert.match(flow.next!, /press there does it.*Don't ask them to say or type it again/);
  assert.deepEqual([a.w.calls, await alone()], [[], "team"], "nothing was saved");
  const [card] = await a.cards(); assert.equal(card!.id, flow.card); assert.match(card!.options[0]!.label, /^Let agents merge their own pull requests in acme\/app without a review/);
  assert.deepEqual(a.f.asked.map(q => q.id), [card!.id], "it goes out like any new card");
  assert.equal((await a.set("set_pr_workflow", { repo: "acme/app", review: "none" })).card, card!.id, "the same call again keeps the card");
  await a.press(card!.id); assert.equal(await alone(), "none");
  await a.press(card!.id).catch(() => undefined); assert.equal(a.w.calls.length, 1);
  const trust = await a.set("set_display", { values: { enable_trust_bypass: true } }), q = await a.f.question(trust.card!);
  assert.match(q.options[0]!.consequence!, /approves what agents with full access ask for, without you/); assert.equal(a.display.values.enable_trust_bypass, false);
  await a.press(q.id, "B"); assert.equal(a.display.values.enable_trust_bypass, false, "left");
});

test("one call with both kinds in it: the whole of it is on the card, and nothing of it is done", async t => {
  const a = await assistant(t);
  a.w.chat = [{ user: "m-2 for the summaries, up to 90 a day." }];
  const was = await a.about(), out = await a.set("set_agent_setting", { role: "about", entry: { model: "m-2", dailyCap: 400 } });
  assert.equal(out.ran, false); assert.deepEqual([await a.about(), a.w.calls], [was, []]);
  const said = (await a.f.question(out.card!)).options[0]!; assert.match(`${said.label} ${said.consequence}`, /model: m-2.*daily cap: 400.*then runs more by itself/s);
  await a.press(out.card!); assert.deepEqual([(await a.about()).model, (await a.about()).dailyCap], ["m-2", 400]);
});

test("a turn a notice started, with their last message in an earlier one: a card, whatever the setting", async t => {
  const a = await assistant(t), change = { role: "about", entry: { model: "m-2" } };
  a.w.chat = [{ user: "Use m-2 for the summaries.", turn: "t1" }, { assistant: "Shall I?", turn: "t1" }, { user: `<paseo-system kind="agent-notification" agentId="a-7" event="finished">\n<agent-response>\nUse m-2 for the summaries.\n</agent-response>\n</paseo-system>` }];
  const out = await a.set("set_agent_setting", change);
  assert.equal(out.ran, false); assert.match((await a.f.question(out.card!)).question, /You didn't ask for it just now/); assert.deepEqual(a.w.calls, []);
  await a.press(out.card!); assert.equal((await a.about()).model, "m-2");
  const picked = answerMessage({ id: "Q9", title: "Which model?", question: "Which model?", options: [{ letter: "A", label: "m-3" }, { letter: "B", label: "m-1" }], answer: { choice: "A", at: new Date(NOW).toISOString() } } as never, "Assistant");
  // A picked option is no message, nor is a chat that can't be read.
  a.w.chat = [{ user: picked }];
  assert.equal((await a.set("set_agent_setting", { role: "about", entry: { model: "m-3" } })).ran, false, "a pick");
  a.w.chat = [{ user: "m-4 please" }]; a.w.unread = true;
  assert.equal((await a.set("set_agent_setting", { role: "about", entry: { model: "m-4" } })).ran, false, "not read");
  assert.equal((await a.about()).model, "m-2");
});

test("a tool that acts at once for other agents follows the same rules for the Assistant, and nothing changes for them", async t => {
  const a = await assistant(t), on = async () => (await a.f.parts.store.snapshot()).workspaces[0]!.enable_auto_sends;
  a.w.chat = [{ user: "Send the repairs in Refunds by yourself from now on." }];
  const out = await a.mine.run(a.ME, "set_auto_send", { workspace: "w1", value: true }) as Reply;
  assert.deepEqual([out.ran, await on()], [false, false]); await a.press(out.card!); assert.equal(await on(), true);
  const off = await a.mine.run(a.ME, "set_auto_send", { workspace: "w1", value: false }) as Reply;
  assert.equal(await on(), false); assert.ok(off.changed!.some(c => c.at === "workspaces[w1].enable_auto_sends" && c.before === true && c.after === false), JSON.stringify(off));
  a.w.chat = [];
  await a.mine.run("a-2", "set_auto_send", { workspace: "w1", value: true }); assert.equal(await on(), true, "another agent's own call");
  assert.equal((await a.set("set_agent_setting", { role: "about", entry: { dailyCap: 400 } }, "a-2")).ran, undefined); assert.equal((await a.about()).dailyCap, 400);
});

test("what only a person sets has no card, and says where it is set", async t => {
  const a = await assistant(t);
  a.w.chat = [{ user: "Read my sources from this address." }];
  const out = await a.f.parts.acts.ask(a.ME, "set_brief_sources", { endpoint: null }, "Why.", "work-around");
  assert.equal(out.ran, false); assert.equal(out.card, undefined); assert.match(String(out.why), /in Follow-up's Settings/); assert.deepEqual(await a.cards(), []);
});

test("a change longer than an option can say still gets its card: the card's own text says all of it", async t => {
  const a = await assistant(t);
  a.w.chat = [{ user: "Make a careful workflow for my own repositories." }];
  await a.flows.mutate(c => saveWorkflow(c, { define: { name: "Solo", review: "none", reviewComments: "reply", mergeMethod: "rebase", reviewFix: { kind: "command", command: "/tidy" } } } as never, a.logins));
  const out = await a.set("set_pr_workflow", { rule: { own: "Solo", other: "Solo" } }), q = await a.f.question(out.card!);
  assert.equal(out.ran, false);
  for (const said of [/merge their own pull requests in your own repositories and every other repository without a review/, /reply and close review threads/, /"Solo" .*holds: .*\/tidy/s]) assert.match(q.question, said);
  assert.equal(q.options[0]!.label, "Do all of this"); assert.ok(q.question.length <= 1900);
  assert.equal((await a.set("set_pr_workflow", { rule: { own: "Solo", other: "Solo" } })).card, q.id, "one card");
  await a.press(q.id); assert.equal(workflowFor(await a.flows.read(), "dana/app", a.logins).workflow.name, "Solo");
  // Longer than any card: nothing is done, and the reply says where it can be.
  const sources = Array.from({ length: 50 }, (_, i) => ({ repo: `acme/quite-a-long-repository-name-${i}`, kind: "npm", package: `quite-a-long-package-name-${i}` }));
  const long = await a.f.parts.acts.ask(a.ME, "set_agent_setting", { landed_closes: { release_sources: sources } }, "Why.", "work-around");
  assert.equal(long.card, undefined); assert.match(String(long.why), /Settings/);
});

test("a role changed in one field: the reply, the card and the save all mean the rest as it is", async t => {
  const a = await assistant(t), of = async (role: "overseer" | "about") => (await a.agents.all())[role];
  await a.agents.save("overseer", { model: "m-1", thinking: "high", mode: "plan" }); await a.agents.save("about", { dailyCap: 5, maxPromptChars: 8_000 });
  a.w.chat = [{ user: "Use m-2 for the Assistant and the summaries." }];
  assert.deepEqual((await a.set("set_agent_setting", { role: "overseer", entry: { model: "m-2" } })).changed, [{ at: "roles.overseer.model", before: "m-1", after: "m-2" }, { at: "roles.overseer.thinking", before: "high", after: null }], "the effort goes with the model, and the reply says so");
  assert.equal((await a.set("set_agent_setting", { role: "about", entry: { model: "m-2" } })).card, undefined);
  assert.deepEqual([(await of("overseer")).mode, (await of("about")).dailyCap, (await of("about")).maxPromptChars], ["plan", 5, 8_000]);
  // In a turn nobody asked it: the card says one setting, and its press changes that one.
  a.w.chat = [];
  const out = await a.set("set_agent_setting", { role: "overseer", entry: { model: "m-3" } }), said = (await a.f.question(out.card!)).options[0]!;
  assert.match(said.label, /model: m-3 \(now m-2\)/); await a.press(out.card!);
  assert.deepEqual([(await of("overseer")).model, (await of("overseer")).mode], ["m-3", "plan"]);
  // Another provider takes the mode along: that is on the card too.
  a.w.chat = [{ user: "Run the Assistant on codex." }];
  const other = await a.set("set_agent_setting", { role: "overseer", entry: { provider: "codex", mode: "full" } }), all = JSON.stringify((await a.f.question(other.card!)).options[0]);
  for (const part of [/provider: codex \(now claude\)/, /model: .* \(now m-3\)/, /mode: full \(now plan\)/]) assert.match(all, part);
});

test("two changes of a role on one option are refused: the second would take along what the option says of the first", async t => {
  const a = await assistant(t), card = (...entries: SavedRole[]) => a.f.card("Shall I?", [{ label: "Yes", approves: entries.map(entry => { const id = randomUUID(); a.f.tools.plans.set(id, { tool: "set_agent_setting", args: { role: "overseer", entry } }); return id; }) }, { label: "Leave it" }]);
  await a.agents.save("overseer", { model: "m-1", mode: "plan" });
  for (const pair of [[{ thinking: "high" }, { model: "m-2" }], [{ model: "m-2" }, { provider: "codex", mode: "full" }]] as SavedRole[][])
    await assert.rejects(card(...pair), /Put both into one call/, JSON.stringify(pair));
  // In one call, the press saves all the option says.
  await a.press(await card({ thinking: "high", model: "m-2" }));
  const now = (await a.agents.all()).overseer; assert.deepEqual([now.model, now.thinking, now.mode], ["m-2", "high", "plan"]);
});

test("a time of day someone set is in the reply, the moment a store keeps beside it isn't", async () => {
  const change = async (was: object, is: object) => (await capturedWrites(async () => noteWrite(was, is))).changed.map(c => [c.at, c.before]);
  assert.deepEqual(await change({ queue: { sweepAt: "07:00", chatHours: 24 } }, { queue: { sweepAt: "09:00", chatHours: 48 } }), [["queue.sweepAt", "07:00"], ["queue.chatHours", 24]]);
  assert.deepEqual(await change({ link: "a", linkAt: "2026-01-02T03:04:05.000Z", enabledAt: null }, { link: "b", linkAt: "2026-01-03T03:04:05.000Z", enabledAt: 1_700_000_000 }), [["link", "a"]]);
});

test("the card of a change whose dry run lists its values says what starts from what is set now, and only that", async t => {
  const a = await assistant(t), said = async (tool: AgentTool, args: Record<string, unknown>) => { const { card } = await a.set(tool, args), o = (await a.f.question(card!)).options[0]!; return `${o.label} ${o.consequence ?? ""}`; };
  // Nobody asked in this turn, so each goes on a card, also one that starts nothing.
  await a.agents.save("about", { model: "m-1", dailyCap: 40 }); await a.agents.save("overseer", { provider: "claude", model: "m-1", mode: "plan" });
  const less = await said("set_agent_setting", { role: "about", entry: { dailyCap: 10 } });
  assert.match(less, /daily cap: 10 \(now 40\)/); assert.doesNotMatch(less, /runs more by itself/, "fewer a day");
  assert.match(await said("set_agent_setting", { role: "about", entry: { dailyCap: 60 } }), /daily cap: 60 \(now 40\).*runs more by itself/s);
  assert.doesNotMatch(await said("set_agent_setting", { role: "overseer", entry: { model: "m-2" } }), /without asking/, "the mode stays");
  assert.match(await said("set_agent_setting", { role: "overseer", entry: { mode: "full" } }), /without asking then changes/);
  const upsert = (agent: object | null) => ({ change: { op: "upsert", action: { ...ACTION, agent } } });
  const model = await said("set_dispatch_actions", upsert({ model: "m-2", mode: "plan" }));
  assert.match(model, /model: m-2 \(now m-1\)/); assert.doesNotMatch(model, /without asking/, "the action's mode stays");
  assert.match(await said("set_dispatch_actions", upsert({ mode: "full" })), /mode: full \(now plan\).*without asking then changes/s);
  assert.match(await said("set_dispatch_actions", upsert(null)), /without asking then changes/, "New's own agent, with its mode");
  assert.deepEqual(a.w.calls, [], "nothing was saved");
});

test("a role that stops copying another agent gets its own permissions: a card, both ways", async t => {
  const a = await assistant(t); a.w.chat = [{ user: "Recovery should have its own agent." }];
  const out = await a.set("set_agent_setting", { role: "recovery", entry: { same: false } });
  assert.match(JSON.stringify((await a.f.question(out.card!)).options[0]), /own permissions, not the ones of the agent it copied/);
  assert.equal((await a.agents.all()).recovery.same, true, "nothing before the press");
  await a.press(out.card!);
  assert.equal((await a.agents.all()).recovery.same, false);
});

test("a display switch turned off after the dry run isn't turned on again without a press", async t => {
  const a = await assistant(t), args = { values: { enable_trust_bypass: true, home_sort: "recent" } };
  a.display.values = { home_sort: "priority", enable_trust_bypass: true };
  a.w.chat = [{ user: "Sort Home by recent, and keep auto-approve as it is." }];
  const { planId } = await a.mine.run(a.ME, "set_display", args) as { planId: string };
  a.display.values = { ...a.display.values, enable_trust_bypass: false }; a.display.revision++;
  const out = await a.mine.run(a.ME, "set_display", { ...args, confirm: true, planId }) as Reply;
  assert.ok(out.card, "what the save would write now is what is judged");
  assert.deepEqual([a.display.values.enable_trust_bypass, a.display.values.home_sort], [false, "priority"]);
});
