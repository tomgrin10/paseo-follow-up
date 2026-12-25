// Invariants 1308 (one-read-keeps-the-budget) and 1308.2 (held-is-not-failed). A user reported that one read of one
// source took more than Follow-up's whole hourly budget, and that what the budget held read as a source that failed.
// Every name, message and number here is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { tempDir, testStore } from "./support/store-temp-dir";
import { CHAT_TOOLS, DANA, fakeMcpproxy, historyText, testCompass, type Msg } from "./support/compass-fakes";
import { AiJobs, HeldError, type Runner } from "../server/ai-jobs";
import { askSource, toolsHash, type AskResult } from "../server/ask";
import { BriefSources } from "../server/brief-sources";
import { CompassStore } from "../server/compass";
import { MorningBriefStore } from "../server/morning-brief";
import { AgentReader, claudeListFailure, RESULT_TOKENS, SourceToolsStore } from "../server/source-hosts";
import { SourceDirectory } from "../server/source-tools";
import { sourceId, type ReadTool } from "../shared/brief-sources";
import { ceilingVerdict, MODEL_CEILING, STEP_AFTER_READ, type UsageRow } from "../shared/usage-record";

const NOW = Date.parse("2026-11-24T09:00:00Z"); // a Tuesday
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const usage = (at: number, inputTokens: number): UsageRow => ({ v: 1, at: iso(at), kind: "job", name: "rank", trigger: "background", provider: "claude", model: "haiku", workspaceId: null, ok: true, reason: null, inputTokens, cachedInputTokens: 0, outputTokens: 0, costUsd: null, durationMs: 1 });

// ---------- the budget ----------

test("a read that takes a model leaves room for the step after it; the limit itself is the same", () => {
  const nearly = [usage(NOW - 60_000, MODEL_CEILING.tokensPerHour - 5_000)];
  assert.equal(ceilingVerdict(nearly, NOW).allowed, true, "any other job still fits");
  assert.equal(ceilingVerdict(nearly, NOW, MODEL_CEILING, STEP_AFTER_READ).allowed, false, "a read would leave nothing for its extraction");
  const calls = Array.from({ length: MODEL_CEILING.callsPerHour - 1 }, () => usage(NOW - 60_000, 1));
  assert.equal(ceilingVerdict(calls, NOW).allowed, true);
  assert.equal(ceilingVerdict(calls, NOW, MODEL_CEILING, STEP_AFTER_READ).allowed, false, "nor the hour's last call");
  assert.deepEqual(MODEL_CEILING, { tokensPerHour: 120_000, callsPerHour: 30 });
});

test("a held job goes on when enough of the hour has passed for it to fit, not when the oldest job has", () => {
  const rows = [usage(NOW - 50 * 60_000, 1_000), usage(NOW - 20 * 60_000, 130_000), usage(NOW - 10 * 60_000, 2_000)];
  assert.equal(ceilingVerdict(rows, NOW).resetsAt, iso(NOW + 40 * 60_000), "the small oldest one leaving changes nothing");
  assert.equal(ceilingVerdict(rows, Date.parse(ceilingVerdict(rows, NOW).resetsAt!)).allowed, true, "and it does fit then");
  assert.equal(ceilingVerdict([], NOW).resetsAt, null);
});

test("a job with a share of its own counts only its own jobs, a job that keeps room counts them all: each holds at its own line", async t => {
  const dir = await tempDir(t, "own-share-"), CEILING = { tokensPerHour: 100_000, callsPerHour: 50 }, share = { tokensPerHour: 60_000, callsPerHour: 50 };
  const jobs = new AiJobs({ logPath: join(dir, "usage.jsonl"), now: () => NOW, ceiling: CEILING });
  const run = (name: string, inputTokens: number, keep?: { tokens: number; calls: number }) =>
    jobs.run({ name, prompt: "x", schema: z.object({}), keep, runner: async () => ({ text: "{}", costUsd: null, inputTokens, outputTokens: 0 }) });
  // The other feature spends more than the share: it never counts against the backlog's own.
  assert.equal((await run("other", 70_000)).ok, true);
  assert.equal((await run("backlog", 15_000)).ok, true);
  assert.equal(await jobs.under("backlog", share), true, "15,000 of its 60,000, whatever the others spent");
  assert.equal(await jobs.under("other", share), false, "70,000 of 60,000: its own line");
  assert.equal(await jobs.room(), "ok", "the hour itself has room");
  // 85,000 of 100,000: a read that must leave 12,000 still fits, and 3,000 later it doesn't, while a plain job does.
  assert.equal((await run("read", 3_000, STEP_AFTER_READ)).ok, true, "it counts every job, and still fits");
  const held = await run("read", 1, STEP_AFTER_READ);
  assert.equal(!held.ok && held.reason, "ceiling"); assert.equal(!held.ok && held.heldUntil, iso(NOW + 3_600_000), "held, with when it goes on");
  assert.equal(await jobs.under("backlog", share), true, "the held read takes nothing from the share");
  assert.equal((await run("backlog", 1)).ok, true, "a job that keeps nothing uses the room that was left");
  // Both at once: only its own rows, and the room it must leave of its own share.
  const both = (tokens: number) => jobs.record!.ceiling(share, { only: r => r.name === "backlog", keep: { tokens, calls: 0 } });
  assert.deepEqual([(await both(44_000)).allowed, (await both(45_000)).allowed, (await both(0)).tokens], [true, false, 15_001]);
});

// ---------- the guarded reader turn (a Claude Code that can't make a read itself) ----------

const TRACKER = "Acme Tracker", CHAT = "Acme Chat";
const listed = (server: string, name: string): ReadTool => ({ server, name, description: name, props: ["limit"], required: [] });
/**
 * A fake `claude` as 2.1.354 behaves: a result over MAX_MCP_OUTPUT_TOKENS goes to a file in its own folder, the stream
 * and the model get a line naming it, and the file is gone when it exits. It reports as input what the model was sent.
 */
async function fakeClaude(dir: string, o: { chars: number; blocks?: boolean; points?: string; leaves?: boolean }): Promise<{ command: string; runs: () => Promise<{ argv: string[]; cap: string }[]> }> {
  const log = join(dir, "runs.jsonl"); const command = join(dir, "claude");
  await writeFile(command, `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const argv = process.argv.slice(2); if (argv.includes("--input-format")) process.exit(1);
let input = ""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  const cap = process.env.MAX_MCP_OUTPUT_TOKENS || "25000";
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, cap }) + "\\n");
  const emit = o => fs.writeSync(1, JSON.stringify(o) + "\\n");
  let sent = argv.includes("--tools") ? 300 : 20000, total = sent, n = 0; const made = [];
  const folder = path.join(${JSON.stringify(join(dir, "config"))}, "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"), "run", "tool-results");
  for (const m of input.matchAll(/^\\d+\\. (\\S+) (.*)$/gm)) {
    const id = "t" + (++n), text = "WHOLE " + m[1] + " " + "y".repeat(${o.chars}) + " END";
    let full = [{ type: "text", text }];
    if (text.length / 4 > Number(cap)) {
      fs.mkdirSync(folder, { recursive: true });
      const file = path.join(folder, m[1].replace(/__/g, "-") + "-" + n + "x.txt"); made.push(file);
      fs.writeFileSync(file, ${o.blocks ? "JSON.stringify([{ type: \"text\", text }, { type: \"text\", text: \"SECOND\" }], null, 2)" : "text"});
      full = "Error: result (" + text.length.toLocaleString("en-US") + " characters) exceeds maximum allowed tokens. Output has been saved to " + (${JSON.stringify(o.points ?? "")} || file) + ".\\nFormat: Plain text\\nUse offset and limit.";
    }
    sent += (typeof full === "string" ? full.length : text.length) / 4; total += sent;
    emit({ type: "assistant", message: { content: [{ type: "tool_use", id, name: m[1], input: JSON.parse(m[2]) }] } });
    emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: full }] }, tool_use_result: full });
  }
  setTimeout(() => {
    ${o.leaves ? "" : "for (const f of made) fs.unlinkSync(f);"}
    emit({ type: "result", subtype: "success", result: "done", total_cost_usd: 0.001, usage: { input_tokens: Math.round(total), output_tokens: 5 } });
  }, 400);
});
`);
  await chmod(command, 0o755);
  return { command, runs: async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l)) };
}

const gone = () => Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
async function reader(t: test.TestContext, o: Parameters<typeof fakeClaude>[1] & { run?: (command: string, args: string[]) => Promise<string>; now?: () => number; jobs?: AiJobs }) {
  const dir = await tempDir(t, "one-read-"); await mkdir(join(dir, "config"));
  const claude = await fakeClaude(dir, o);
  const jobs = o.jobs ?? new AiJobs({ logPath: join(dir, "usage.jsonl"), now: o.now });
  const store = testStore(SourceToolsStore, dir);
  await store.mutate(f => { for (const [s, n] of [[TRACKER, "list_issues"], [CHAT, "search_messages"]]) f.servers[s] = { at: iso(NOW), tools: [listed(s, n)] }; });
  const agent = new AgentReader({ jobs, store, claude: claude.command, claudeConfigDir: join(dir, "config"), claudeJson: join(dir, "none.json"), gatherMs: 5, now: o.now,
    run: o.run ?? (async (c, a) => { if (c === claude.command && a[0] === "mcp") return `${TRACKER}: https://mcp.example.com/a - ✔ Connected\n${CHAT}: https://mcp.example.com/b - ✔ Connected\nAcme Extra: https://mcp.example.com/c - ✔ Connected`; throw gone(); }),
    role: async () => ({ provider: "claude", model: "haiku" }), wanted: async () => new Set([TRACKER, CHAT]) });
  const read = (server: string, tool: string, trigger: "background" | "developer" = "background", args: Record<string, unknown> = { limit: 50 }) => agent.read(server, tool, args, { reason: "t", timeoutMs: 5_000, trigger });
  return { dir, claude, jobs, agent, read, store };
}

test("a large first read, then the extraction: the reply comes whole, the model never sees it, and the hour has room for the next step", async t => {
  const h = await reader(t, { chars: 400_000 });
  const [a, b] = await Promise.all([h.read(TRACKER, "list_issues"), h.read(CHAT, "search_messages")]);
  assert.match(a, /^WHOLE mcp__Acme_Tracker__list_issues y+ END$/); assert.equal(a.length > 400_000, true);
  assert.match(b, /^WHOLE mcp__Acme_Chat__search_messages /, "each caller has its own server's reply");
  const [run] = await h.claude.runs();
  assert.equal(run.cap, String(RESULT_TOKENS));
  assert.equal(run.argv[run.argv.indexOf("--tools") + 1], "ToolSearch", "Claude Code's own tools aren't sent with every step");
  assert.equal(run.argv[run.argv.indexOf("--disallowedTools") + 1], "mcp__Acme_Extra", "nor the tools of a server nobody reads");
  const spent = await h.jobs.record!.ceiling();
  assert.ok(spent.tokens < 10_000, `the read took ${spent.tokens} tokens; the model would have read 200,000`);
  const next = await h.jobs.run({ name: "compass-extract", prompt: "x", schema: z.object({ ok: z.boolean() }), runner: async () => ({ text: "{\"ok\":true}", costUsd: null, inputTokens: 9_000, outputTokens: 200 }) });
  assert.equal(next.ok, true, "the extraction after it runs");
});

test("a reply in several blocks comes back as its words; an older Claude Code that leaves the file is read the same", async t => {
  const h = await reader(t, { chars: 9_000, blocks: true, leaves: true });
  assert.match(await h.read(TRACKER, "list_issues"), /^WHOLE mcp__Acme_Tracker__list_issues y+ END\nSECOND$/);
});

test("a line that only claims to name a saved result is never read as one, and never returned as the data", async t => {
  const outside = join(await tempDir(t, "one-read-outside-"), "tool-results"); await mkdir(outside);
  const secret = join(outside, "mcp-Acme_Tracker-list_issues-1x.txt"); await writeFile(secret, "PRIVATE WORDS");
  const h = await reader(t, { chars: 9_000, points: secret });
  await assert.rejects(h.read(TRACKER, "list_issues"), (e: Error) => /too long/.test(e.message) && !/PRIVATE|saved to|\//.test(e.message));
});

// ---------- Claude Code's server list fails ----------

test("a failed Claude Code list says how it failed, with nothing it was given or printed", () => {
  const e = (x: object) => claudeListFailure(Object.assign(new Error("Command failed: claude mcp list --token hush\nhttps://mcp.example.com/private"), { stdout: "hush", ...x }));
  assert.match(e({ killed: true, signal: "SIGTERM", code: null }), /in time/);
  assert.match(e({ code: 3 }), /exit code 3/);
  assert.match(e({ code: "EACCES" }), /couldn't be read/);
  for (const x of [{ killed: true }, { code: 3 }, {}]) assert.doesNotMatch(e(x), /hush|example\.com|token/);
});

test("a failed Claude Code list costs no other CLI its servers, its own stay with the reason, and a read asks again before it uses them", async t => {
  let down = false, now = NOW; let command = "";
  const h = await reader(t, { chars: 10, now: () => now, run: async (c, a) => {
    if (c === "codex") return JSON.stringify([{ name: "acme-cx", enabled: true }]);
    if (c === command && a[0] === "mcp") { if (down) throw Object.assign(new Error("Command failed: claude mcp list"), { code: 1 }); return `${TRACKER}: https://mcp.example.com/a - ✔ Connected`; }
    throw gone();
  } });
  command = h.claude.command;
  assert.deepEqual((await h.agent.servers()).map(s => s.name), [TRACKER, "acme-cx"]);
  down = true; now += 61_000;
  assert.deepEqual((await h.agent.servers()).map(s => s.name), ["acme-cx"], "Codex's servers read on");
  const row = (await h.agent.upstreams()).find(u => u.name === TRACKER)!;
  assert.equal(row.connected, false); assert.match(row.unchecked!, /exit code 1/);
  assert.deepEqual((await h.agent.tools({ list: "none" })).map(x => x.server), [TRACKER], "its source keeps its recipe");
  await assert.rejects(h.read(TRACKER, "list_issues"), /couldn't be checked: Claude Code couldn't list its servers \(exit code 1\)/, "the old list is no proof it may be read now");
  assert.equal((await h.claude.runs()).length, 0);
  down = false; now += 61_000;
  assert.match(await h.read(TRACKER, "list_issues"), /^WHOLE/, "and it reads again once the list answers");
  assert.equal(h.agent.listError(), null);
});

test("with no other server to show, the failed list is the answer", async t => {
  const h = await reader(t, { chars: 10, run: async (c, a) => { if (a[0] === "mcp" && c !== "codex" && c !== "pi") throw Object.assign(new Error("x"), { killed: true, signal: "SIGTERM" }); throw gone(); } });
  await assert.rejects(h.agent.servers(), /in time/);
});

// ---------- held is not failed, and it goes on ----------

const DM = { kind: "conversation" as const, sub: "dm" as const, id: DANA, name: "Dana" };
const ROOM = { kind: "conversation" as const, sub: "channel" as const, id: "C0000ROOM", name: "acme-room" };
const said = (at: string, text: string): Msg => ({ by: DANA, name: "Dana", at, text });

test("Compass: a place held for budget says when it goes on, keeps its cursor, and goes on alone when there is room", async t => {
  const dir = await tempDir(t, "held-compass-"); let now = NOW;
  const answers: Record<string, Msg[]> = { [DANA]: [said("2026-11-23T14:00:00Z", "ACME-12 the invoice export is really important")], C0000ROOM: [said("2026-11-23T15:00:00Z", "ACME-13 the webhook retries matter too")] };
  const mcp = fakeMcpproxy({ tools: CHAT_TOOLS(), answer: (_, a) => historyText(answers[String(a.channel_id)] ?? []) });
  // The first extraction is big enough to fill the hour; the second place's is held.
  let size: number = MODEL_CEILING.tokensPerHour; const prompts: string[] = [];
  const runner: Runner = async i => { prompts.push(i.prompt); return { text: JSON.stringify({ notes: [], retracts: [], nothing: true }), costUsd: null, inputTokens: size, outputTokens: 0 }; };
  const store = testStore(CompassStore, dir); let n = 0;
  const compass = testCompass(dir, { settings: testStore(MorningBriefStore, dir), store, tools: mcp.tools, jobs: new AiJobs({ runner, logPath: join(dir, "usage.jsonl"), now: () => now }),
    role: async () => ({ provider: "claude", model: "haiku", thinking: null, label: "Claude" }), clock: async () => ({ timeZone: "UTC", workdays: ["Mon", "Tue", "Wed", "Thu", "Fri"] }), sweepAt: async () => "08:00",
    index: async () => ({ workspaces: [], issueWorkspace: () => null }), now: () => now, newId: () => `s-held${++n}` });
  await store.mutate(f => { f.readDay = null; });
  // Added while nothing is due, so the first read is the morning's own.
  await compass.set({ source: { label: "Dana", who: { kind: "person", person: { id: DANA, name: "Dana" } }, places: [DM, ROOM], roles: ["priorities"] } }, "developer");
  await compass.idle(); await store.mutate(f => { f.cursors = {}; f.day = null; f.lastRead = null; }); prompts.length = 0; mcp.calls.length = 0;
  now += 2 * HOUR;
  const morning = await compass.tick();
  assert.deepEqual([morning!.trigger, morning!.ok, morning!.error], ["morning", true, null], "waiting is no failure of the read");
  const key = `conversation:${ROOM.id}`;
  const held = (await compass.view()).places[key];
  assert.deepEqual([held.status, held.heldUntil, held.at], ["paused", iso(now + HOUR), null], "it says when, and its messages are still to read");
  assert.match(held.error!, /^Waiting: .*budget/);
  assert.equal((await compass.view()).places[`conversation:${DANA}`].status, "ok");
  assert.equal((await compass.view()).today.extractions, 1, "a job that never ran is none of the day's");
  now += 30 * 60_000; assert.equal(await compass.tick(), null, "not before");
  now += 31 * 60_000; mcp.calls.length = 0; prompts.length = 0; size = 100;
  assert.equal((await compass.tick())!.trigger, "held");
  assert.ok(mcp.calls.filter(c => c.sub === "tool-read").every(c => c.args.channel_id === ROOM.id), "the place that worked isn't read again");
  assert.equal(prompts.length, 1); assert.match(prompts[0], /webhook retries matter/);
  const after = (await compass.view()).places[key];
  assert.deepEqual([after.status, after.heldUntil, after.at], ["ok", null, "2026-11-23T15:00:00.000Z"]);
  assert.equal(await compass.tick(), null, "and nothing comes round again");
});

test("a scheduled ask without mcpproxy: held it keeps what it had and its window, and asks again when there is room", async t => {
  const dir = await tempDir(t, "held-ask-"); const store = testStore(MorningBriefStore, dir); const id = sourceId(TRACKER);
  let now = Date.parse("2026-11-24T07:05:00Z"); const since: number[] = []; let hold = true;
  const tools = new SourceDirectory(async () => { throw gone(); });
  tools.useAgent({ tools: async () => [listed(TRACKER, "list_things")], upstreams: async () => [{ name: TRACKER, host: "claude", enabled: true, connected: true, authenticated: true, oauth: false, quarantined: false, action: null, summary: null, tools: 1, listed: true }], wantedNow: async () => new Set([TRACKER]), listError: () => null } as unknown as AgentReader);
  const yesterday = iso(now - 24 * HOUR); const item = { title: "ACME-14 needs you", why: "asked", url: null, due: null };
  await store.mutate(f => { f.sources.on[id] = true; f.sources.asked[id] = { at: yesterday, preview: false, items: [item] as never, calls: [], error: null }; });
  const ask = async (_: string, o: { since: number }): Promise<AskResult> => { since.push(o.since); return hold ? { at: iso(now), items: [], calls: [], error: "Waiting: the budget is used.", plan: null, held: { until: iso(now + HOUR), why: "Waiting: the budget is used.", retry: false } } : { at: iso(now), items: [], calls: [], error: null, plan: null }; };
  const sources = new BriefSources({ store, tools, deviceZone: () => "UTC", now: () => now, ranker: async () => null, sweep: async () => null, githubAccounts: async () => ["alice"], probe: async () => {}, ask: ask as never } as never);
  await sources.tick(); await sources.settled();
  const row = (await sources.view()).sources.find(r => r.id === id)!;
  assert.deepEqual([row.health, row.heldUntil, row.detail], ["ok", iso(now + HOUR), "Waiting: the budget is used."], "waiting, not failed");
  assert.equal((await sources.view()).line.tone, "muted");
  assert.equal((await store.read()).sources.asked[id].at, yesterday); assert.equal((await store.read()).sources.asked[id].items.length, 1, "what it found before stays");
  now += 30 * 60_000; await sources.tick(); assert.equal(since.length, 1, "not before");
  now += 31 * 60_000; hold = false; await sources.tick(); await sources.settled();
  assert.deepEqual(since, [Date.parse(yesterday), Date.parse(yesterday)], "it still covers everything since the last one");
  now += 60_000; await sources.tick(); await sources.settled(); assert.equal(since.length, 2, "once");
  assert.equal((await sources.view()).sources.find(r => r.id === id)!.heldUntil, undefined);
});

test("one held read holds the whole ask: half a morning is never kept as all of it", async () => {
  const tools = [listed(TRACKER, "list_a"), listed(TRACKER, "list_b")]; let extracted = 0;
  const directory = { serverTools: async () => tools, callTool: async (_: string, tool: string) => { if (tool === "list_b") throw new HeldError({ why: "Waiting: the budget is used.", until: iso(NOW + HOUR) }); return "{\"rows\":[]}"; } };
  const plan = { v: 2 as const, at: iso(NOW), hash: toolsHash(tools), says: null, steps: [{ use: "read" as const, tool: "list_a", args: {} }, { use: "read" as const, tool: "list_b", args: {} }] };
  const r = await askSource({ tools: directory as never, jobs: new AiJobs({ runner: async () => { extracted++; return { text: "{\"items\":[]}", costUsd: null, inputTokens: 1, outputTokens: 1 }; } }), role: async () => ({ provider: "claude", model: null, thinking: null }) }, TRACKER, { since: NOW - HOUR, now: NOW, timeZone: "UTC", plan, trigger: "background" });
  assert.deepEqual(r.held, { until: iso(NOW + HOUR), why: "Waiting: the budget is used.", retry: false });
  assert.equal(extracted, 0); assert.ok(r.plan, "the plan it made is kept, so it isn't made again");
});

test("listing a new server's tools waits for room too: its row says when, and the listing isn't an error", async t => {
  const full = (dir: string, now: () => number) => new AiJobs({ logPath: join(dir, "usage.jsonl"), now, ceiling: { tokensPerHour: 0, callsPerHour: 0 } });
  const dir = await tempDir(t, "held-list-");
  const h = await reader(t, { chars: 10, now: () => NOW, jobs: full(dir, () => NOW) });
  await h.store.mutate(f => { delete f.servers[TRACKER]; });
  await h.agent.tools({ list: "wanted" });
  const row = (await h.agent.upstreams()).find(u => u.name === TRACKER)!;
  assert.deepEqual([row.heldUntil, row.listError], [iso(NOW + HOUR), null]); assert.match(row.summary!, /^Waiting/);
  assert.equal((await h.claude.runs()).length, 0);
});
