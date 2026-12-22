import test from "node:test";
import assert from "node:assert/strict";
import { heardOf, LOST_JOB_MS, LOST_JOBS_PER_PASS, planQuiet, quietView, readTurn, type AgentRow, type QuietAnswer, type QuietBook } from "../shared/quiet-agents";
import { emptyWakeBook, WAKE_DEFAULTS, type WakeSettings } from "../shared/task-wakes";
import { NOT_A_STOP } from "../shared/landed-closes";
import type { Obligation, Workspace } from "../shared/model";
import { until } from "./support/until";
import { workspace } from "./fixtures";

/**
 * an-agent-that-goes-quiet-is-heard: an agent on no task that ends its work without a word is heard about once by the
 * agent that started it, and an agent whose background job is gone hears that itself. Names and times are invented.
 */
const t0 = Date.parse("2026-12-22T09:00:00Z");
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const MAIN = "aaaa1111-main", LEAD = "bbbb2222-lead", FEN = "cccc3333-fen";
const row = (id: string, parentAgentId: string | null, patch: Partial<AgentRow> = {}): AgentRow => ({ id, title: id.slice(9), parentAgentId, workspaceId: "kiln", archived: false, live: false, waits: false, jobs: 0, held: false, failed: false, ...patch });
const kiln = (obligations: Obligation[] = []) => workspace({ id: "kiln", mainAgentId: MAIN, prs: [], obligations });
const team = (fen: Partial<AgentRow> = {}, lead: Partial<AgentRow> = {}, main: Partial<AgentRow> = {}) => [row(MAIN, null, main), row(LEAD, MAIN, lead), row(FEN, LEAD, fen)];
type Answer = (key: string, id: string, first: boolean) => QuietAnswer | undefined;
/** A pass a minute; each read asked for is answered before the next one. */
function run(rows: (minute: number) => AgentRow[], minutes: number, o: { ws?: Workspace[]; answer?: Answer; started?: (minute: number) => string[]; book?: QuietBook; from?: number } = {}) {
  const book = o.book ?? { agents: {}, jobs: {}, sent: {} };
  const answers = new Map<string, QuietAnswer>();
  const wakes: { minute: number; to: string; kind: string; about: string[]; text: string }[] = [], settled: string[] = [];
  for (let m = o.from ?? 0; m <= minutes; m++) {
    const plan = planQuiet(rows(m), o.ws ?? [kiln()], book, { stopMs: 15 * MIN, escalateMs: 30 * MIN, perHour: 3, started: new Set(o.started?.(m) ?? []), answers }, t0 + m * MIN);
    answers.clear();
    for (const r of plan.reads) { const a = (o.answer ?? (() => ({ turn: "quiet", heard: false })))(r.key, r.id, r.first); if (a) answers.set(r.key, a); }
    for (const w of plan.wakes) wakes.push({ minute: m, to: w.to, kind: w.kind, about: w.agents.map(a => a.id), text: w.text });
    settled.push(...plan.settled.map(s => s.why));
  }
  return { book, wakes, settled };
}
/** Fen works for its first five minutes. */
const worked = (m: number) => team({ live: m < 5 });

test("an-agent-that-goes-quiet-is-heard: its starter hears once after 15 minutes; if that one never runs, the next one up; then nobody", () => {
  const { wakes, settled } = run(worked, 300);
  assert.deepEqual(wakes.map(w => [w.minute, w.to, w.about]), [[21, LEAD, [FEN]], [51, MAIN, [FEN]]]);
  assert.match(wakes[0]!.text, /^Follow-up: fen \(cccc3333\), which you started, has been idle for 1[56] min without a word\. Read its last turn/);
  assert.match(wakes[1]!.text, /started by lead, .*lead was told and hasn't acted/);
  assert.deepEqual(settled, ["top"]);
  for (const w of wakes) assert.doesNotMatch(w.text, NOT_A_STOP);
});

test("an-agent-that-goes-quiet-is-heard: at most two hear about one agent, however deep it sits", () => {
  const moss = "dddd4444-moss";
  const { wakes, settled } = run(m => [...team(), row(moss, FEN, { live: m < 5 })], 300);
  assert.deepEqual(wakes.map(w => [w.to, w.about]), [[FEN, [moss]], [LEAD, [moss]]]);
  assert.deepEqual(settled, ["top"]);
});

test("an-agent-that-goes-quiet-is-heard: once the starter runs a turn it is in its hands", () => {
  const { wakes, settled } = run(m => team({ live: m < 5 }, { live: m === 25 }), 300);
  // The lead is itself an agent another one started: its own turn ends without a word too, and the main agent hears that.
  assert.deepEqual(wakes.filter(w => w.about.includes(FEN)).map(w => w.to), [LEAD]);
  assert.ok(settled.includes("acted"));
});

test("an-agent-that-goes-quiet-is-heard: an agent already idle is never listed, whatever happens around it", () => {
  assert.deepEqual(run(() => team({}, { live: true }), 300).wakes, []);
});

test("an-agent-that-goes-quiet-is-heard: a turn that starts and ends between two passes counts", () => {
  assert.deepEqual(run(() => team(), 40, { started: m => m === 3 ? [FEN] : [] }).wakes.map(w => w.to), [LEAD]);
});

test("an-agent-that-goes-quiet-is-heard: nothing is said while something will bring it back, or once it said something", () => {
  const cases: [string, (m: number) => AgentRow[], Parameters<typeof run>[2]?][] = [
    ["it waits on a job, a permission or a heartbeat", m => team({ live: m < 5, waits: m >= 5 })],
    ["a Session Guard pause holds it", m => team({ live: m < 5, held: m >= 5 })],
    ["it was archived", m => team({ live: m < 5, archived: m >= 10 })],
    ["it goes on by itself", m => team({ live: m < 5 || m > 15 })],
    ["it told its starter", worked, { answer: () => ({ turn: "told", heard: false }) }],
    ["another agent asked, not its starter", worked, { answer: () => ({ turn: "asked-by-another", heard: false }) }],
    ["it only answered", worked, { answer: () => ({ turn: "no-work", heard: false }) }],
    ["its starter got its finish notice", worked, { answer: () => ({ turn: "quiet", heard: true }) }],
    ["its starter looked at it before the 15 minutes were over", worked, { answer: (_k, _i, first) => ({ turn: "quiet", heard: !first }) }],
    ["the workspace isn't followed", worked, { ws: [{ ...kiln(), enable_tracking: false }] }],
    ["nobody started it", m => [row(FEN, null, { live: m < 5 })]],
    ["it is a workspace's main agent", worked, { ws: [kiln(), workspace({ id: "yard", mainAgentId: FEN, prs: [] })] }],
  ];
  for (const [name, rows, o] of cases) assert.deepEqual(run(rows, 120, o).wakes, [], name);
});

test("an-agent-that-goes-quiet-is-heard: an open task covers its agent and those below it, but not everyone under the main agent", () => {
  const task = (workingAgentId: string, status: Obligation["status"] = "working"): Obligation => ({ id: "task-aa11bb22", title: "Glaze the pots", status, afterPrs: [], evidence: "", enable_follow_up: false, revision: 1, workingAgentId });
  const heard = (o: Obligation) => run(worked, 40, { ws: [kiln([o])] }).wakes.length;
  assert.equal(heard(task(FEN)), 0); assert.equal(heard(task(LEAD)), 0, "its owner's wake says it");
  assert.equal(heard(task(MAIN)), 1, "the main agent's own task says nothing about the agents it runs");
  assert.equal(heard(task(FEN, "done")), 1, "a finished task covers nobody");
});

test("an-agent-that-goes-quiet-is-heard: the lowest one first, and an agent waits while one below it works", () => {
  const { wakes } = run(m => team({ live: m < 20 }, { live: m < 5 }), 300);
  assert.deepEqual(wakes.slice(0, 1).map(w => [w.minute, w.to, w.about]), [[36, LEAD, [FEN]]], "the lead ended its turn at 5, but its own agent worked on");
});

test("an-agent-that-goes-quiet-is-heard: several at once are one message, and the hourly cap holds", () => {
  const many = Array.from({ length: 4 }, (_, i) => `dddd000${i}-pot${i}`);
  const together = run(m => [row(MAIN, null), ...many.map(id => row(id, MAIN, { live: m < 5 }))], 40);
  assert.equal(together.wakes.length, 1); assert.equal(together.wakes[0]!.about.length, 4); assert.match(together.wakes[0]!.text, /4 agents went idle without a word:\n- /);
  const spread = run(m => [row(MAIN, null), ...many.map((id, i) => row(id, MAIN, { live: m < 5 + i * 5 }))], 60);
  assert.equal(spread.wakes.length, 3, "the fourth waits for the hour to pass");
});

test("an-agent-that-goes-quiet-is-heard: an archived starter is skipped, a held one waited for", () => {
  assert.deepEqual(run(m => team({ live: m < 5 }, { archived: true }), 40).wakes.map(w => w.to), [MAIN]);
  assert.deepEqual(run(m => team({ live: m < 5 }, { held: m < 60 }), 61).wakes.map(w => [w.minute, w.to]), [[61, LEAD]]);
});

test("an-agent-that-goes-quiet-is-heard: a restart in the middle of a turn is heard, though its timeline can't be read", () => {
  const before = run(() => team({ live: true }), 5);
  const after = run(() => team(), 40, { book: structuredClone(before.book), from: 6, answer: () => ({ heard: false }) });
  assert.deepEqual(after.wakes.map(w => w.to), [LEAD]);
  assert.equal(quietView(run(worked, 25).book, "kiln", true)[0]?.lastWake?.dryRun, true, "workspace_status shows it");
});

test("a-lost-job-is-heard-by-its-agent: a job gone with no turn after it is one message to that agent, main agents too", () => {
  const { wakes } = run(m => team({}, {}, { waits: m < 10, jobs: m < 10 ? 2 : 0 }), 200);
  assert.deepEqual(wakes.map(w => [w.kind, w.minute, w.to]), [["job", 10 + LOST_JOB_MS / MIN, MAIN]]);
  assert.match(wakes[0]!.text, /your 2 background jobs are no longer running/); assert.doesNotMatch(wakes[0]!.text, NOT_A_STOP);
  for (const [name, rows, started] of [
    ["the job's end started a turn", (m: number) => team({}, {}, { waits: m < 10, jobs: m < 10 ? 1 : 0, live: m === 11 }), []],
    ["that turn fell between two passes", (m: number) => team({}, {}, { waits: m < 10, jobs: m < 10 ? 1 : 0 }), [12]],
    ["Paseo counts it again", (m: number) => team({}, {}, { waits: m !== 10, jobs: m === 10 ? 0 : 1 }), []],
  ] as [string, (m: number) => AgentRow[], number[]][]) assert.deepEqual(run(rows, 60, { started: m => started.includes(m) ? [MAIN] : [] }).wakes, [], name);
});

test("a-lost-job-is-heard-by-its-agent: a restart that ends many jobs opens a few agents at a time, and none is dropped", () => {
  const ids = Array.from({ length: 12 }, (_, i) => `eeee00${String(i).padStart(2, "0")}-pot`);
  const { wakes } = run(m => ids.map(id => row(id, null, { waits: m < 3, jobs: m < 3 ? 1 : 0 })), 30);
  for (let m = 0; m <= 30; m++) assert.ok(wakes.filter(w => w.minute === m).length <= LOST_JOBS_PER_PASS);
  assert.deepEqual(new Set(wakes.map(w => w.to)).size, 12); assert.equal(wakes.length, 12);
});

const note = (from: string, text: string, event = "message") => ({ type: "tool_call", callId: "n", name: "agent_message", status: "completed", agentMessage: { event, sender: { id: from, title: "x" }, text }, detail: { type: "plain_text", text } });
const call = (name: string, detail: object) => ({ type: "tool_call", callId: "c", name, status: "completed", detail });
const shell = (command: string, output = "") => call("Bash", { type: "shell", command, output });
const says = (text: string) => ({ type: "assistant_message", text });

test("an-agent-that-goes-quiet-is-heard: what its last work was, read from its timeline", () => {
  const brief = note(LEAD, "Glaze the pots"), job = call("task_notification", { type: "plain_text", text: "done" }), watch = call("change_request_update", { type: "plain_text", text: "merged" });
  const read = (...items: object[]) => readTurn(items, LEAD);
  assert.equal(read(brief, shell("make glaze"), says("Glazed")), "quiet");
  assert.equal(read(brief, shell("make glaze"), job, says("The kiln is done")), "quiet", "a job's end is no new ask");
  assert.equal(read(brief, shell("make"), says("x"), note("ffff-other", "", "finished"), says("Fine")), "quiet", "nor is another agent's finish notice");
  assert.equal(read(brief, says("On it")), "no-work"); assert.equal(read(brief, watch, says("Merged")), "no-work");
  assert.equal(read(brief, shell("make"), call("mcp__paseo__send_agent_prompt", { type: "unknown", input: { agentId: LEAD, prompt: "Glazed" } })), "told");
  assert.equal(read(brief, shell(`paseo send ${LEAD.slice(0, 8)} "Glazed"`)), "told");
  assert.equal(read(brief, call("mcp__paseo__follow_update_obligation", { type: "unknown", input: { status: "done" } })), "told");
  assert.equal(read(brief, shell("paseo ls", `${LEAD} idle`)), "quiet", "a list that names everyone tells nobody");
  assert.equal(read({ type: "user_message", text: "Which glaze is this?" }, shell("ls"), says("Blue")), "asked-by-another", "the developer asked, and reads it there");
  assert.equal(read(brief, shell("make"), note("ffff-other", "The blue is out"), shell("ls"), says("Noted")), "asked-by-another");
  assert.equal(read(brief, note("ffff-other", "The blue is out"), shell("make")), "quiet", "cut off in the middle of its work");
  assert.equal(read(shell("make"), says("Glazed")), "quiet", "a turn so long its ask isn't in the page");
});

test("an-agent-that-goes-quiet-is-heard: whether its starter heard of it since", () => {
  const at = iso(t0), before = iso(t0 - MIN), after = iso(t0 + MIN);
  const heard = (item: object, timestamp = after) => heardOf([{ item, timestamp }], FEN, at);
  assert.ok(heard(note(FEN, "", "finished"))); assert.ok(!heard(note(FEN, "Half way"), before)); assert.ok(!heard(note(LEAD, FEN)));
  assert.ok(heard(call("mcp__paseo__get_agent_activity", { type: "unknown", input: { agentId: FEN } })));
  assert.ok(!heard(shell("paseo ls", `${FEN} idle`)));
  assert.ok(heard(shell("paseo run --mode x 'Glaze'", `${FEN}\nGlazed`), before), "a run that waited for it started before it ended");
  assert.ok(!heard(shell("paseo run -d 'Glaze'", FEN), before), "a detached one says only that it started");
});

test("the worker: a quiet agent's timelines are read off the pass, logged in a dry run and one queued message when live", async t => {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tempDir } = await import("./support/store-temp-dir");
  const { TaskWakes, WAKE_LOG } = await import("../server/task-wakes");
  const dir = await tempDir(t, "follow-quiet-");
  let now = t0, settings: WakeSettings = WAKE_DEFAULTS, rows: AgentRow[] | null = null, reads: string[] = [];
  const wakes = new TaskWakes(dir, {
    snapshot: async () => ({ workspaces: [kiln()] }) as never, enabled: async () => true, settings: async () => settings, agent: async () => ({ status: "idle", archived: false }), now: () => now,
    quiet: { agents: async () => rows, entries: async (id, since) => { reads.push(`${id.slice(9)}${since ? " since" : ""}`); return id === FEN ? [{ item: note(LEAD, "Glaze"), timestamp: iso(now - 9 * MIN) }, { item: shell("make"), timestamp: iso(now - MIN) }] : id === LEAD ? [] : null; } },
  });
  const queued: { id: string; kind: string; text: string; ref: Record<string, string> }[] = [];
  let channel: { resolve(i: unknown): Promise<object> };
  wakes.attachQueue({ enqueue: (i: never) => { queued.push(i); return i; }, register: (_k: string, c: never) => { channel = c; } } as never);
  const pass = async (n: number) => { for (let i = 0; i < n; i++) { now += MIN; await wakes.evaluate(); await until(() => (wakes as unknown as { reading: Set<string> }).reading.size === 0); } };
  // The directory hasn't answered yet: a turn seen meanwhile isn't lost.
  wakes.turnStarted(FEN); await pass(2);
  rows = team(); await pass(20);
  assert.deepEqual(reads, ["fen", "lead since", "lead since"], "its last turn once, its starter then and when due");
  assert.equal(queued.length, 0, "a dry run sends nothing");
  const log = async () => (await readFile(join(dir, WAKE_LOG), "utf8")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual((await log()).map(l => [l.event, l.kind, l.dryRun, l.to, l.agents[0].id]), [["wake", "agents", true, LEAD, FEN]]);
  assert.equal((await wakes.quiet("kiln"))[0]!.id, FEN);
  settings = { ...WAKE_DEFAULTS, dryRun: false }; await pass(20);
  assert.equal(queued.length, 0, "going live starts from nothing: what the dry run listed isn't sent");
  wakes.turnStarted(FEN); await pass(20);
  assert.deepEqual(queued.map(q => [q.kind, q.ref.agentId, q.ref.about]), [["wake", LEAD, FEN]]);
  const item = { ...queued[0]!, state: "queued" };
  assert.ok("target" in await channel!.resolve(item));
  rows = team({ live: true }); assert.ok("cancel" in await channel!.resolve(item), "it works again");
  // A lost job: the message names no task and no agent, and still goes.
  rows = team({}, {}, { jobs: 1, waits: true }); await pass(2); rows = team(); await pass(8);
  const job = queued.find(q => q.id.startsWith("wake:job:"))!;
  assert.equal(job.ref.agentId, MAIN); assert.ok("target" in await channel!.resolve({ ...job, state: "queued" }));
  assert.deepEqual(emptyWakeBook().jobs, {});
});

test("an-agent-that-goes-quiet-is-heard: only a loaded agent's timeline is read, back to a time and no further", async () => {
  const { daemonDirectory } = await import("../server/inbox-directory");
  let loaded = false; const pages: string[] = [];
  const client = { fetchAgentTimeline: async (_id: string, o: { direction: string; cursor?: { seq: number } }) => {
    pages.push(o.direction); const end = o.cursor?.seq ?? 500;
    return { entries: Array.from({ length: 100 }, (_, i) => ({ item: says(String(end - 100 + i)), seqStart: end - 100 + i, timestamp: iso(t0 - (500 - (end - 100 + i)) * (MIN / 60)) })), startCursor: { epoch: "e", seq: end - 100 }, hasOlder: end > 100, error: null, gap: false, staleCursor: false };
  } };
  const directory = daemonDirectory({ live: async () => loaded ? { id: FEN, status: "idle", activeTurn: null } : { id: FEN, status: "idle" } } as never, (async (work: (c: unknown) => unknown) => work(client)) as never);
  assert.equal(await directory.liveEntries!(FEN, null), null); assert.deepEqual(pages, [], "never wakes one");
  loaded = true;
  assert.equal((await directory.liveEntries!(FEN, null))!.length, 100);
  const back = (await directory.liveEntries!(FEN, iso(t0 - 150_000)))!;
  assert.equal(back.length, 200); assert.equal((back[0]!.item as { text: string }).text, "300", "oldest first");
});

/** A live worker with invented agents, one pass a minute; `entries` answers a timeline read. */
async function worker(t: import("node:test").TestContext, rows: (minute: number) => AgentRow[], entries: (id: string) => { item: unknown; timestamp?: string }[], homes: string[] = ["kiln"]) {
  const { tempDir } = await import("./support/store-temp-dir");
  const { TaskWakes } = await import("../server/task-wakes");
  let minute = 0, status = "idle";
  const queued: { id: string; messageId: string; ref: Record<string, string>; state: string }[] = [], reads: string[] = [];
  let channel: { resolve(i: unknown): Promise<object> };
  const wakes = new TaskWakes(await tempDir(t, "follow-quiet-"), {
    snapshot: async () => ({ workspaces: homes.map(id => ({ ...kiln(), id, mainAgentId: `main-${id}` })) }) as never, enabled: async () => true,
    settings: async () => ({ ...WAKE_DEFAULTS, dryRun: false }), agent: async () => ({ status, archived: false }), now: () => t0 + minute * MIN,
    quiet: { agents: async () => rows(minute), entries: async id => { reads.push(id); return entries(id); } },
  });
  // The real queue's rule: an id it holds is not taken twice.
  wakes.attachQueue({ enqueue: (i: never) => { if (!queued.some(q => q.id === (i as { id: string }).id)) queued.push(i); return i; }, register: (_k: string, c: never) => { channel = c; } } as never);
  const reading = (wakes as unknown as { reading: Set<string> }).reading;
  return {
    wakes, queued, reads, set: (s: string) => { status = s; }, resolve: (n = 0) => channel.resolve(queued[n]),
    to: async (end: number) => { for (; minute <= end; minute++) { await wakes.evaluate(); await until(() => reading.size === 0); } },
  };
}
const did = [{ item: shell("make"), timestamp: iso(t0 + 4 * MIN) }];
const heardAbout = (w: { queued: { ref: Record<string, string> }[] }) => w.queued.flatMap(q => (q.ref.about ?? "").split(",")).filter(Boolean).sort();

test("an-agent-that-goes-quiet-is-heard: timelines that can't be read go last and are given up on; the others are heard", async t => {
  const bad = ["bad00001-ash", "bad00002-elm", "bad00003-oak"];
  const w = await worker(t, m => [row(LEAD, MAIN), ...[...bad, FEN].map(id => row(id, LEAD, { live: m < 5 }))], id => { if (bad.includes(id)) throw new Error("timeline timed out"); return id === LEAD ? [] : did; });
  await w.to(6);
  assert.ok(w.reads.includes(FEN), "read in the second pass, ahead of the three that failed in the first");
  await w.to(60);
  assert.deepEqual(heardAbout(w), [FEN]);
  for (const id of bad) assert.equal(w.reads.filter(r => r === id).length, 3, "three tries each, then no more");
});

test("an-agent-that-goes-quiet-is-heard: one agent hears about two workspaces in one pass, each in its own message", async t => {
  const moss = "dddd4444-moss";
  const w = await worker(t, m => [row(LEAD, null, { workspaceId: "elsewhere" }), row(FEN, LEAD, { live: m < 5 }), row(moss, LEAD, { live: m < 5, workspaceId: "glaze" })], id => id === LEAD ? [] : did, ["kiln", "glaze"]);
  await w.to(40);
  assert.deepEqual(heardAbout(w), [FEN, moss]);
  assert.equal(new Set(w.queued.map(q => q.messageId)).size, 2);
});

test("a-lost-job-is-heard-by-its-agent: a turn since then makes it no news, running or already over", async t => {
  const rows = (m: number) => [row(LEAD, null, { jobs: m < 5 ? 1 : 0, waits: m < 5 })];
  const w = await worker(t, rows, () => []);
  await w.to(20);
  assert.ok("target" in await w.resolve());
  w.set("running"); assert.ok("cancel" in await w.resolve(), "not after that turn either: it isn't put off");
  w.set("idle"); assert.ok("target" in await w.resolve());
  w.wakes.turnStarted(LEAD); assert.ok("cancel" in await w.resolve(), "it ran one meanwhile");
});

test("a-lost-job-is-heard-by-its-agent: an agent that left Paseo's list leaves the book", () => {
  const { book } = run(m => m < 5 ? team({}, {}, { jobs: 1, waits: true }) : [], 6);
  assert.deepEqual(book.jobs, {});
});
