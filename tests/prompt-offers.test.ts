import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as agentText from "../shared/agent-text.mjs";
import { PromptOffers, WATCH_MAX_MS, watchLaunches, type LaunchWatch } from "../server/prompt-offers";
import { changedInstructions, textHash, withSystemPrompt, type PromptDeps, type PromptRecord } from "../server/session-prompt";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

// Invariant 147: a changed workspace text reaches the agent once, and counts as given only when the session got it. A
// plugin reload runs the open of a live session again and keeps only its tools (Paseo 0.17.5+): `reattach` below. A real
// one launches a session with the prompt it returned: `reopen`.

const ENV = { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_BRIEF: "opencode" };
type Scope = { contributor?: boolean; workflow?: { mode: string } } | null;

async function agent(t: TestContext, scope: Scope, { watched = true } = {}) {
  const file = join(await tempDir(t, "prompt-offers-"), "prompt-a1.json");
  const text = () => now.scope && agentText.workspaceText({ contributor: now.scope.contributor, workflow: now.scope.workflow, native: true, clientEntry: "/fixture/client.js", bridge: "/fixture/mcp.mjs" });
  const watches: { alive: boolean; ended: boolean; launched(id: string): void }[] = [];
  const worker = () => new PromptOffers({
    read: async id => id === "a1" ? JSON.parse(await readFile(file, "utf8")) as PromptRecord : null,
    write: async (id, record) => { if (id === "a1") await writeFile(file, JSON.stringify(record)); },
    watch: async launched => {
      now.asked++; await now.start; if (!now.watched) return null;
      const w = { alive: true, ended: false, launched }; watches.push(w);
      return { alive: () => w.alive, end: () => { w.ended = true; } } satisfies LaunchWatch;
    },
  });
  const now = { scope, watched, start: Promise.resolve() as Promise<void>, asked: 0, offers: worker() };
  const open = async (reason: string) => {
    const deps: PromptDeps = { hostSupports: async () => true, providerSupports: async () => true, bridge: async () => agentText as never, workspace: async () => text(), record: (id, hash, why) => now.offers.opened(id, hash, why) };
    return (await withSystemPrompt({ agentId: "a1", provider: "opencode", purpose: "interactive", reason, env: { ...ENV } }, deps)).appendSystemPrompt?.join("\n\n") ?? "";
  };
  /** The launch is on file once a later step ran. */
  const launch = async () => { for (const w of watches) if (!w.ended && w.alive) w.launched("a1"); await now.offers.tell("nobody", "x"); };
  const session = {
    now, watches, text, open, launch,
    record: async () => JSON.parse(await readFile(file, "utf8")) as PromptRecord,
    write: (record: object) => writeFile(file, JSON.stringify(record)),
    reattach: () => open("refresh"),
    reopen: async (reason = "refresh") => { const prompt = await open(reason); await launch(); return prompt; },
    /** Follow-up reloads or updates: a new worker, which remembers only the file. */
    reload: () => { now.offers.stop(); now.offers = worker(); },
    toolCall: () => changedInstructions("a1", { workspace: async () => text(), tell: (id, hash) => now.offers.tell(id, hash) }),
    running: () => watches.filter(w => !w.ended).length,
  };
  await session.reopen("create");
  return session;
}

const CHANGES: Record<string, [Scope, Scope]> = {
  "a workspace tracked after the session opened": [null, {}],
  "a role change": [{ contributor: true }, {}],
  "a PR workflow change": [{ workflow: { mode: "github" } }, { workflow: { mode: "graphite" } }],
};
for (const [name, [from, to]] of Object.entries(CHANGES)) {
  test(`${name}, then a plugin reload: the next tool call gives the new instructions, once`, async t => {
    const s = await agent(t, from); const before = s.text();
    s.now.scope = to; assert.notEqual(s.text(), before, "the text changed");
    s.reload(); await s.reattach();
    assert.equal(await s.toolCall(), s.text(), "the session never got them, so the tool call brings them");
    assert.equal(await s.toolCall(), null, "once");
    for (let i = 0; i < 2; i++) { s.reload(); await s.reattach(); assert.equal(await s.toolCall(), null, "a further reload doesn't repeat them"); }
    assert.equal(s.running(), 0, "nothing is watched");
  });
  test(`${name}, then a real reopen: the prompt has the new instructions, no tool call repeats them`, async t => {
    const s = await agent(t, from);
    s.now.scope = to; s.reload(); await s.reattach(); // the re-attach before an idle prompt's reopen
    assert.ok((await s.reopen()).includes(s.text()!));
    assert.equal(await s.toolCall(), null);
    assert.deepEqual(Object.keys(await s.record()).sort(), ["at", "hash"]);
    s.reload(); await s.reattach(); assert.equal(await s.toolCall(), null, "nor after another reload");
    assert.equal(s.running(), 0);
  });
}

test("a real open that fails after the handler leaves the old record: the running session still gets the change", async t => {
  const s = await agent(t, { contributor: true });
  s.now.scope = {}; await s.open("refresh"); // no launch follows
  assert.equal(await s.toolCall(), s.text()); assert.equal(await s.toolCall(), null);
  assert.equal(s.running(), 0);
});

test("a launch nobody saw (the worker stopped, no watch, a dropped connection): given once more, never twice", async t => {
  const cases: Record<string, (s: Awaited<ReturnType<typeof agent>>) => Promise<unknown>> = {
    "worker stopped": async s => { await s.open("refresh"); s.reload(); await s.reattach(); },
    "no watch": async s => { s.now.watched = false; await s.open("refresh"); },
    "connection dropped": async s => { await s.open("refresh"); s.watches.at(-1)!.alive = false; await s.launch(); },
  };
  for (const [name, run] of Object.entries(cases)) {
    const s = await agent(t, { contributor: true }); s.now.scope = {};
    await run(s);
    assert.equal(await s.toolCall(), s.text(), name); assert.equal(await s.toolCall(), null, `${name}: once`);
    s.reload(); await s.reattach(); assert.equal(await s.toolCall(), null, `${name}: nor after a reload`);
  }
});

test("a launch can't confirm another open's text: with two different texts on offer the last is given once more", async t => {
  const s = await agent(t, { contributor: true });
  s.now.scope = {}; await s.open("refresh");
  s.now.scope = { workflow: { mode: "graphite" } }; await s.open("refresh");
  await s.launch(); // seen late: it may be the first open's
  assert.equal(await s.toolCall(), s.text()); assert.equal(await s.toolCall(), null);
});

test("text back to the recorded one: the offer is dropped, nothing is said", async t => {
  for (const how of ["tool call", "open"] as const) {
    const s = await agent(t, { contributor: true });
    s.now.scope = {}; await s.reattach(); assert.equal(s.running(), 1);
    s.now.scope = { contributor: true }; if (how === "open") await s.reattach();
    assert.equal(await s.toolCall(), null, how);
    assert.equal((await s.record()).offered, undefined, how); assert.equal(s.running(), 0, how);
    s.now.scope = {}; assert.equal(await s.toolCall(), s.text(), `${how}: a later change still arrives`);
  }
  // Uncertain: the session may run on the offered text, so the recorded one is said once.
  const s = await agent(t, { contributor: true });
  s.now.scope = {}; await s.open("refresh"); s.reload(); s.now.scope = { contributor: true };
  assert.equal(await s.toolCall(), s.text()); assert.equal(await s.toolCall(), null);
});

test("the watch runs only while something is on offer, one for all agents, and always ends", async t => {
  const same = await agent(t, {}); same.reload(); await same.reattach();
  assert.equal(same.watches.length, 0, "an unchanged text starts none");
  const ends: Record<string, (s: Awaited<ReturnType<typeof agent>>) => unknown> = { launched: s => s.launch(), "tool call": s => s.toolCall(), "closed or archived": s => s.now.offers.forget("a1"), "worker stops": s => s.now.offers.stop() };
  for (const [name, end] of Object.entries(ends)) {
    const s = await agent(t, null); s.now.scope = {}; await s.reattach(); await s.now.offers.opened("a2", "x", "refresh");
    assert.equal(s.watches.length, 1, name); assert.equal(s.running(), 1, name);
    if (name !== "worker stops") s.now.offers.forget("a2");
    await end(s); assert.equal(s.running(), 0, name);
  }
});

test("a watch that starts after its offer was settled ends at once, and that tool call's record stands", async t => {
  for (const how of ["tool call", "closed"] as const) {
    const s = await agent(t, null); s.now.scope = {};
    let start = () => {}; s.now.start = new Promise(resolve => { start = resolve; });
    const opening = s.reattach(); await until(() => s.now.asked === 1, "the open waits for the watch");
    if (how === "tool call") assert.equal(await s.toolCall(), s.text()); else s.now.offers.forget("a1");
    start(); await opening;
    assert.equal(s.running(), 0, how);
    assert.equal(await s.toolCall(), how === "closed" ? s.text() : null, how); assert.equal(await s.toolCall(), null, how);
  }
});

test("two tool calls at once bring the text once", async t => {
  for (const uncertain of [false, true]) {
    const s = await agent(t, { contributor: true }); s.now.scope = {};
    if (uncertain) { await s.reattach(); s.reload(); }
    assert.deepEqual((await Promise.all([s.toolCall(), s.toolCall(), s.toolCall()])).filter(Boolean), [s.text()]);
  }
});

test("a watch holds the connection for minutes at most; its offers then count as uncertain", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = await agent(t, { contributor: true }); s.now.scope = {}; await s.reattach();
  t.mock.timers.tick(WATCH_MAX_MS - 1); assert.equal(s.running(), 1);
  t.mock.timers.tick(1); assert.equal(s.running(), 0);
  await s.launch(); // too late to be seen
  assert.equal(await s.toolCall(), s.text()); assert.equal(await s.toolCall(), null);
  s.now.scope = null; await s.reattach(); s.now.scope = { contributor: true }; await s.reopen();
  assert.equal(s.running(), 0, "a settled watch leaves no timer behind"); t.mock.timers.tick(WATCH_MAX_MS);
});

test("an agent opened before its text was recorded, and tracked later, gets the text once", async t => {
  const s = await agent(t, null); await s.write(null as never); // no record
  s.reload(); await s.reattach();
  assert.equal((await s.record()).hash, "", "nothing given yet");
  s.now.scope = {}; assert.equal(await s.toolCall(), s.text()); assert.equal(await s.toolCall(), null);
});

test("records work both ways across an update and a rollback", async t => {
  const s = await agent(t, { contributor: true }); const old = s.text()!;
  await s.write({ hash: textHash(old), at: 1 }); // as 2.10.1 wrote it
  s.reload(); assert.equal(await s.toolCall(), null, "an older record is read as given");
  s.now.scope = {}; await s.reattach();
  // 2.10.1 compares `hash` alone: what is only offered still reads as a change there.
  assert.equal((await s.record()).hash, textHash(old));
  assert.equal(typeof (await s.record()).at, "number");
});

test("watchLaunches: only a starting agent counts, on one held connection that end() lets go", async () => {
  let update = (_message: unknown) => {}; let released = 0, done = 0; const asked: unknown[] = [];
  const client = { connectionState: { status: "connected" }, observeAgents: (o: unknown) => { asked.push(o); return { ready: Promise.resolve(), subscribe: (l: { update(m: unknown): void }) => { update = l.update; }, release: async () => { released++; } }; } };
  const seen: string[] = [];
  const watch = await watchLaunches(id => seen.push(id), async work => { const r = await work(client as never); done++; return r; });
  for (const status of ["idle", "initializing", "running", "closed"]) update({ type: "agent_update", payload: { agent: { id: status, status } } });
  update({ type: "agent_update", payload: { kind: "remove", agentId: "gone" } });
  assert.deepEqual(seen, ["initializing"]); assert.deepEqual(asked, [{ filter: { statuses: ["initializing"] } }]);
  assert.equal(watch!.alive(), true); client.connectionState.status = "disconnected"; assert.equal(watch!.alive(), false);
  watch!.end(); await until(() => done === 1, "the connection let go"); assert.equal(released, 1);
});

test("watchLaunches: a connection that fails or never answers holds no open back, and lets go", async t => {
  assert.equal(await watchLaunches(() => {}, async () => { throw new Error("Paseo is down"); }), null);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let released = 0;
  const hung = watchLaunches(() => {}, work => work({ observeAgents: () => ({ ready: new Promise(() => {}), subscribe() {}, release: async () => { released++; } }) } as never), 1_000);
  t.mock.timers.tick(1_000);
  assert.equal(await hung, null);
  t.mock.timers.reset(); await until(() => released === 1, "the observation released");
});
