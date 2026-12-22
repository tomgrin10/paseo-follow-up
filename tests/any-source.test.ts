import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, testStore } from "./support/store-temp-dir";
import { askSource, type AskPlan } from "../server/ask";
import { AiJobs, type Runner } from "../server/ai-jobs";
import { claudeReads, codexReads, codexTools } from "../server/cli-reads";
import { AgentReader, SourceToolsStore } from "../server/source-hosts";
import { SourceDirectory } from "../server/source-tools";
import { plainSays } from "../shared/ask";
import { parseReadTools } from "../shared/brief-sources";
import { runSteps, toStep, withValues, type PlanStep } from "../shared/source-plan";

// Any provider, any source: a made-up server whose notes need a space's id that only another read gives, read through a
// stand-in Codex, with a scripted model that sees only the prompt. Every name and value is invented.
const SERVER = "orchard-notes";
const DAY = 86_400_000;
const NOW = Date.parse("2026-11-24T07:30:00Z");

/** A model as a plain text function: it knows nothing but the prompt, as any provider's would. */
function model() {
  const jobs: string[] = [];
  const runner: Runner = async ({ prompt, system, provider }) => {
    const say = (o: unknown) => ({ text: JSON.stringify(o), costUsd: null, inputTokens: null, outputTokens: null });
    if (!/work out how to read/.test(system)) { jobs.push(`${provider}:items`); return say({ items: [{ title: "Confirm the pear delivery slot", why: "It waits on you", url: "https://notes.example.com/n/pear-slot", due: null }] }); }
    jobs.push(`${provider}:plan`);
    const id = /"id":"(sp-[a-z]+-\d+)"/.exec(prompt)?.[1];
    const since = /Changes since: (\S+)/.exec(prompt)![1];
    if (!id) return say({ look: [{ tool: "list_spaces", args: {} }] });
    return say({ reads: [prompt.includes("- search_notes:") ? { tool: "search_notes", args: { filter: { spaceId: id, changedAfter: since }, order: "newest" } } : { tool: "find_notes", args: { spaceId: id, changedAfter: since } }], says: "Notes in your Orchard space that changed" });
  };
  return { runner, jobs };
}

async function host(t: test.TestContext) {
  const dir = await tempDir(t, "any-source-");
  const calls = join(dir, "calls.jsonl"), shape = join(dir, "shape");
  await writeFile(calls, ""); await writeFile(shape, "");
  const o = { command: join(import.meta.dirname, "fixtures", "fake-codex-app-server.mjs"), env: { ...process.env, CALLS: calls, SHAPE_FILE: shape } };
  const reader = new AgentReader({ jobs: new AiJobs({ runner: async () => { throw new Error("a read asked a model"); } }), store: testStore(SourceToolsStore, dir), gatherMs: 5,
    run: async (c, a) => { if (c === "codex" && a[0] === "mcp") return JSON.stringify([{ name: SERVER, enabled: true }]); throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); },
    role: async () => ({ provider: "codex", model: null }), wanted: async () => new Set([SERVER]),
    direct: { codexTools: s => codexTools(s, o), codexReads: c => codexReads(c, o) } });
  const tools = new SourceDirectory(async () => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); });
  tools.useAgent(reader);
  const took = async () => { const r = (await readFile(calls, "utf8")).trim().split("\n").filter(Boolean).map(l => JSON.parse(l) as [string, Record<string, unknown>]); await writeFile(calls, ""); return r; };
  return { tools, reader, took, setShape: (s: string) => writeFile(shape, s) };
}

for (const provider of ["claude", "codex", "pi", "opencode"]) test(`a source that needs an id first is learned once on ${provider}, then read every morning with no planning, and learned again when its tools change`, async t => {
  const h = await host(t); const m = model();
  const jobs = new AiJobs({ runner: m.runner });
  const ask = (now: number, plan: AskPlan | null) => askSource({ tools: h.tools, jobs, role: async () => ({ provider, model: "any-model", thinking: null }) }, SERVER, { since: now - DAY, now, timeZone: "UTC", plan, trigger: "background" });

  const first = await ask(NOW, null);
  assert.equal(first.error, null);
  assert.deepEqual(first.items.map(i => i.url), ["https://notes.example.com/n/pear-slot"]);
  assert.equal(first.says, "Notes in your Orchard space that changed");
  assert.deepEqual(m.jobs, [`${provider}:plan`, `${provider}:plan`, `${provider}:items`]);
  assert.deepEqual((await h.took()).map(c => c[0]), ["list_spaces", "find_notes"]);
  assert.deepEqual(first.plan!.steps[1].from, [{ at: ["spaceId"], step: 0, path: ["spaces", 0, "id"] }, { at: ["changedAfter"], time: "since", as: "date-time" }]);

  // Next morning: one read, today's window, no planning.
  m.jobs.length = 0;
  const next = await ask(NOW + DAY, first.plan);
  assert.equal(next.error, null);
  assert.deepEqual(m.jobs, [`${provider}:items`]);
  assert.deepEqual(await h.took(), [["find_notes", { spaceId: "sp-orchard-771", changedAfter: new Date(NOW).toISOString() }]]);

  // The server renames the tool, nests its inputs and wants one more: worked out again once, said, then quiet again.
  await h.setShape("renamed"); await h.tools.discover("always", { list: "wanted" });
  m.jobs.length = 0;
  const fixed = await ask(NOW + 2 * DAY, next.plan);
  assert.deepEqual([fixed.error, fixed.fixed], [null, true]);
  assert.deepEqual((await h.took()).at(-1), ["search_notes", { filter: { spaceId: "sp-orchard-771", changedAfter: new Date(NOW + DAY).toISOString() }, order: "newest" }]);
  m.jobs.length = 0;
  const after = await ask(NOW + 3 * DAY, fixed.plan);
  assert.deepEqual([after.error, after.fixed, m.jobs], [null, false, [`${provider}:items`]]);
  assert.equal(h.reader.turns, 0, "no read started a model turn");
  assert.ok(!(await h.took()).some(c => c[0] === "TURN"));
});

test("a provider that can't be kept from its tools learns nothing: refused before it runs", async t => {
  const h = await host(t); const m = model();
  const r = await askSource({ tools: h.tools, jobs: new AiJobs({ runner: m.runner }), role: async () => ({ provider: "acme-agent", model: null, thinking: null }) }, SERVER, { since: NOW - DAY, now: NOW, timeZone: "UTC", plan: null, trigger: "background" });
  assert.match(r.error!, /unguarded/);
  assert.deepEqual([m.jobs, await h.took()], [[], []]);
});

test("a made-up id is never sent: it must be in a reply, or be a value the tool itself names", async t => {
  const h = await host(t);
  const runner: Runner = async () => ({ text: JSON.stringify({ reads: [{ tool: "find_notes", args: { spaceId: "sp-guess-1" } }] }), costUsd: null, inputTokens: null, outputTokens: null });
  const r = await askSource({ tools: h.tools, jobs: new AiJobs({ runner }), role: async () => ({ provider: "pi", model: null, thinking: null }) }, SERVER, { since: NOW - DAY, now: NOW, timeZone: "UTC", plan: null, trigger: "background" });
  assert.match(r.error!, /find_notes's spaceId isn't in any reply/);
  assert.deepEqual(await h.took(), []);
  const [tool] = parseReadTools(JSON.stringify([{ server_name: SERVER, name: "list_mine", description: "", inputSchema: { properties: { userId: { type: "string", description: "An id, or me for you" }, teamId: { type: "string", enum: ["red", "blue"] } } } }]));
  const clock = { since: NOW - DAY, now: NOW };
  assert.equal(toStep("read", tool, { userId: "me", teamId: "blue" }, [], clock).ok, true);
  assert.deepEqual(toStep("read", tool, { userId: "you2" }, [], clock), { ok: false, input: "userId" });
});

test("a read can't write: a write-shaped name never starts the CLI, and a tool that says it changes things is never listed", async () => {
  await assert.rejects(codexReads([{ server: SERVER, tool: "delete_note", args: {} }], { command: "/nowhere/codex" }), /changes things/);
  await assert.rejects(claudeReads([{ server: SERVER, tool: "send_note", args: {} }], { command: "/nowhere/claude", env: {}, mcp: null }), /changes things/);
  const tools = await codexTools([SERVER], { command: join(import.meta.dirname, "fixtures", "fake-codex-app-server.mjs") });
  assert.deepEqual(tools.map(t => t.name), ["list_spaces", "find_notes"]);
});

test("saved steps: a day and an id inside a query move with today; a reordered list keeps its id; a gone one takes its place's", async () => {
  const clock = { since: Date.parse("2026-11-23T07:00:00Z"), now: NOW };
  const [tool] = parseReadTools(JSON.stringify([{ server_name: SERVER, name: "search", description: "", inputSchema: { properties: { query: { type: "string" } } } }]));
  const reply = { spaces: [{ id: "sp-a-111" }, { id: "sp-b-222" }] };
  const s = toStep("read", tool, { query: 'space = "sp-a-111" AND changed >= 2026-11-23' }, [{ step: 0, reply }], clock);
  assert.ok(s.ok);
  const steps: PlanStep[] = [{ use: "lookup", tool: "spaces", args: {} }, s.step];
  const tomorrow = { since: clock.since + DAY, now: NOW + DAY };
  const at = (r: unknown) => withValues(s.step, new Map([[0, r]]), tomorrow)?.args.query;
  assert.equal(at({ spaces: [{ id: "sp-b-222" }, { id: "sp-a-111" }] }), 'space = "sp-a-111" AND changed >= 2026-11-24');
  assert.equal(at({ spaces: [{ id: "sp-c-333" }] }), 'space = "sp-c-333" AND changed >= 2026-11-24');
  assert.equal(withValues(s.step, new Map([[0, { spaces: [] }]]), tomorrow), null);
  const ran = await runSteps(steps, { clock: tomorrow, lookups: true, call: async tool => tool === "spaces" ? '{"spaces":[]}' : "{}" });
  assert.match(ran.broken!.error!, /isn't there any more/);
});

test("the plain line on the row carries no date, link or full stop", () => {
  assert.equal(plainSays("Notes changed in Orchard since 2026-12-24T07:16:35.683Z."), "Notes changed in Orchard");
  assert.equal(plainSays("Read https://notes.example.com/a notes"), "Read notes");
  assert.equal(plainSays(" . "), null);
});
