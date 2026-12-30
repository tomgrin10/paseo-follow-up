import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { AiJobs, type RunInput } from "../server/ai-jobs";
import { newParts, RANKED_KEPT, RANKINGS_KEPT, rankSeen } from "../server/rank-changes";
import { Ranker, RANKER_ROLE_DEFAULT } from "../server/ranker";
import { PriorityStore } from "../server/priorities";
import { rankWorkstream, type RankInputs } from "../shared/ranker";
import type { WorkstreamRow } from "../shared/overseer";
import { rm, tempDir } from "./support/store-temp-dir";

const HOUR = 3_600_000, NOW = Date.parse("2026-11-10T09:00:00Z");
const pr = (n: number, state: string, checks = "passed") => ({ key: `acme/app#${n}`, number: n, state, checks, threads: 0, url: null }) as WorkstreamRow["prs"][number];
const ws = (id: string, over: Partial<WorkstreamRow> = {}): WorkstreamRow => ({ workspaceId: id, title: `Fern ${id}`, branch: `tom/${id}`, group: "running", ask: null, prs: [pr(1, "OPEN"), pr(2, "OPEN")], keys: ["ACME-2468"], dormant: false, ...over }) as WorkstreamRow;
const inputs = (rows: WorkstreamRow[], over: Partial<RankInputs> = {}): RankInputs => ({ workstreams: rows.map(rankWorkstream), linear: [], slack: [], github: [], planning: null, ...over });
const between = (a: RankInputs, b: RankInputs) => newParts(rankSeen(a, "r"), rankSeen(b, "r"));

test("a-ranking-says-what-changed: agents, running checks and merged PRs each show under their own name", () => {
  const was = inputs([ws("moss")]);
  for (const [name, row, parts] of [
    ["an agent stopped", { group: "waiting" }, ["agents"]], ["checks run again", { prs: [pr(1, "OPEN", "pending"), pr(2, "OPEN", "not_started")] }, ["running checks"]],
    ["a PR merged", { prs: [pr(1, "OPEN"), pr(2, "MERGED")] }, ["merged PRs"]], ["nothing", {}, []],
  ] as [string, Partial<WorkstreamRow>, string[]][]) { assert.deepEqual(between(was, inputs([ws("moss", row)])), parts, name); }
  assert.deepEqual(between(inputs([ws("moss"), ws("old")]), inputs([ws("moss"), ws("old", { dormant: true, group: "quiet" })])), [], "a workspace that went to rest takes nothing from the others");
});

test("a-ranking-says-what-changed: every other input has a part of its own", () => {
  const was = inputs([ws("moss")]), one = (row: Partial<WorkstreamRow>) => inputs([ws("moss", row)]);
  const issue = { key: "ACME-7", title: "Pots", priority: "Urgent", status: "Todo", due: null, project: null, milestone: null, url: null } as RankInputs["linear"][number];
  for (const [part, now] of [
    ["asks", one({ ask: "Which pot?" })], ["needs you", one({ group: "needs" })], ["titles", one({ title: "Moss" })], ["branches", one({ branch: null })], ["keys", one({ keys: [] })],
    ["workspaces", inputs([ws("moss"), ws("new")])], ["PRs", one({ prs: [pr(1, "OPEN"), pr(2, "OPEN"), pr(3, "OPEN")] })], ["PRs", one({ prs: [pr(1, "OPEN"), pr(2, "CLOSED")] })], ["checks", one({ prs: [pr(1, "OPEN", "failed"), pr(2, "OPEN")] })],
    ["linear", inputs([ws("moss")], { linear: [issue] })], ["reviews", inputs([ws("moss")], { github: [{ repo: "acme/app", number: 45, title: "Parcel", url: null, author: null }] })],
    ["chat", inputs([ws("moss")], { slack: [{ where: "DM", who: "Omar", text: "hi", at: null }] })], ["mail", inputs([ws("moss")], { mail: [{ where: "mail", who: "Omar", text: "hi", at: null }] })],
    ["calendar", inputs([ws("moss")], { calendar: [{ title: "Sync", start: "10:00", url: null }] })], ["plan", inputs([ws("moss")], { planning: { title: null, url: null, items: [{ level: "item", title: "Moss", keys: [] }] } })],
    ["other sources", inputs([ws("moss")], { asks: [{ source: "acme-db", items: [] }] })],
    ["notes", inputs([ws("moss")], { compass: [{ source: "Plans", role: "priorities", strength: "high", until: null, what: "Moss first", workspace: "moss", by: "Dana", quote: "moss" }] as RankInputs["compass"] })],
  ] as [string, RankInputs][]) { const got = between(was, now); assert.ok(got.includes(part), `${part}: ${got}`); }
  const asked = one({ ask: "Which pot?" });
  assert.deepEqual(between(asked, was), ["asks"], "an answered ask too"); assert.ok(newParts({}, rankSeen(was, "r")).includes("asks"), "a part never recorded");
  assert.deepEqual(newParts(rankSeen(was, "r"), rankSeen(was, "other")), ["rules"], "another model or other rules");
});

test("a-ranking-says-what-changed: ranker.json keeps the changed parts and the first 15 in order, no text, no extra call, and stays small", async t => {
  const dir = await tempDir(t, "rank-changes-"), id = (i: number) => `wks_${String(i).padStart(16, "0")}`; const calls: RunInput[] = [];
  let now = NOW, over: Partial<WorkstreamRow> = {};
  const rows = () => Array.from({ length: 20 }, (_, i) => ws(id(i), i ? { prs: [pr(1, "OPEN"), ...Array.from({ length: 200 }, (_, n) => pr(100 + n, "MERGED"))] } : over));
  const jobs = new AiJobs({ now: () => now, runner: async input => { calls.push(input); return { text: JSON.stringify({ priorities: rows().map((r, i) => ({ workspace: r.workspaceId, score: i + 10, reason: "Dana asked twice", sources: [] })) }), costUsd: 0, inputTokens: 10, outputTokens: 1 }; } });
  const ranker = new Ranker({ directory: dir, jobs, priorities: new PriorityStore(dir), workstreams: async () => rows(), role: async () => ({ ...RANKER_ROLE_DEFAULT, dailyCap: 2 * RANKINGS_KEPT }), enabled: async () => true, now: () => now, log: () => {},
    sources: { linear: async () => [], slack: async () => [], github: async () => [], planning: async () => null } as unknown as ConstructorParameters<typeof Ranker>[0]["sources"], planningUrl: async () => null });
  const turn = (o: Partial<WorkstreamRow>) => { over = o; now += HOUR; return ranker.run({ trigger: "schedule" }); };
  const best = Array.from({ length: RANKED_KEPT }, (_, i) => id(19 - i));
  await turn({}); await turn({ group: "waiting" }); await turn({ group: "waiting", ask: "Which pot?" });
  assert.equal((await turn({ group: "waiting", ask: "Which pot?" })).skipped, "same");
  assert.equal(calls.length, 3, "one call a ranking, none for the log");
  const { rankings } = await ranker.state();
  assert.deepEqual(rankings.slice(1).map(r => [r.trigger, r.changed, r.first]), [["schedule", ["agents"], best], ["schedule", ["asks"], best]], "a turn that found nothing new isn't one");
  for (let i = 0; i < RANKINGS_KEPT; i++) await turn({ group: i % 2 ? "waiting" : "updates" });
  const file = await readFile(join(dir, "ranker.json"), "utf8");
  assert.equal((await ranker.state()).rankings.length, RANKINGS_KEPT); assert.ok(file.length < 80_000, `${file.length} characters`);
  assert.doesNotMatch(JSON.stringify([(await ranker.state()).rankings, (await ranker.state()).seen]), /Fern|Which pot|ACME/);
});
