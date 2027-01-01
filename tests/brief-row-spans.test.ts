// Invariant 392 (a-brief-row-never-spans-turns): a brief's timeline row is never re-appended once a later turn has
// started. Paseo replaces a re-appended id in place but keeps the row's first position, so the row's coverage runs from
// where the card was first drawn to where it was re-written; a later turn inside that range joins the turns into one
// span, and every whole-turn page Paseo reads (its agent tab, <AgentChat>) widens to the whole history.
import { testStore, rm, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { quiesce, testQueue } from "./support/queue";
import { briefStep, sealedStep, briefSchema, type Brief, type NeedsYouCall, type NeedsYouRecord } from "../shared/brief";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";
import { BriefTimeline } from "../server/brief-timeline";

const T0 = "2026-11-08T10:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();
const ask: NeedsYouCall = { ask: "Pick the cache size for the seat map", kind: "decision", decisions: [{ question: "How large should the cache be?", options: [{ label: "64 MB" }, { label: "256 MB" }], recommend: 0 }] };

/**
 * Paseo's timeline as far as paging goes (server/agent/timeline-projection.ts, 0.20): appending an id it already holds
 * keeps the row's start and moves its end; a row's [start, end] is its source coverage; a whole-turn tail page starts
 * `limit` rows from the end, walks back to its turn's trigger (a user message; plugin rows carry no turn id), then to
 * the start of any coverage it lands inside, again until nothing moves.
 */
class Timeline {
  rows: { kind: "user" | "step" | "plugin"; id: string | null; start: number; end: number }[] = [];
  private seq = 0;
  push(kind: "user" | "step" | "plugin", id: string | null = null) {
    this.seq++;
    const same = id ? this.rows.find(r => r.id === id) : undefined;
    if (same) { same.end = this.seq; return; }
    this.rows.push({ kind, id, start: this.seq, end: this.seq });
  }
  tailWholeTurns(limit: number) {
    let i = Math.max(0, this.rows.length - limit);
    for (;;) {
      const from = i;
      while (i > 0 && this.rows[i]!.kind !== "user") i--;
      const covering = this.rows.findIndex((r, j) => j < i && r.end >= this.rows[i]!.start);
      if (covering >= 0) i = covering;
      if (i === from) return this.rows.slice(i);
    }
  }
}

const agent = (patch: Partial<AgentInfo> & { id: string }): AgentInfo => ({ workspaceId: "w1", parentAgentId: null, title: "Main", status: "idle", archivedAt: null, updatedAt: T0, lastUserMessageAt: null, requiresAttention: false, attentionReason: null, ...patch });
const main = { id: "main", workspaceId: "w1", parentAgentId: null };

async function service(timeline: Timeline, rows: Map<string, Brief> = new Map(), writes: string[] = []) {
  const dir = fileTempDir("brief-spans-");
  const calls: Record<string, NeedsYouRecord> = {};
  const directory: Directory = {
    async agents() { return [agent({ id: "main" })]; }, async workspaces() { return [{ id: "w1", name: "Synthetic workspace" }]; },
    async agent(id) { return id === "main" ? agent({ id }) : null; }, async tail() { return []; }, async clearAttention() {},
  };
  let current: Brief | null = null;
  // The real delivery: BriefTimeline in front of the timeline, the agent always loaded.
  const delivery = new BriefTimeline({ loaded: async () => ({ status: "idle", activeTurn: null }), current: async () => current, append: async (_id, b) => { timeline.push("plugin", b.id); rows.set(b.id, structuredClone(b)); writes.push(b.id); }, sealed: (id, briefId) => inbox.sealed(id, briefId) });
  const inbox: Inbox = testStore(Inbox, dir, {
    enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory,
    sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false },
    guard: async () => null, graceMs: 5, permissionSettleMs: 30_000, settleMs: 40, settleStepMs: 5, now: () => Date.parse(at(1)),
    briefs: { async sink(agentId, brief) {  current = (await inbox.store.snapshot()).entries[agentId]?.brief ?? brief; await delivery.sink(agentId, brief); }, async call(id) { return calls[id] ?? null; }, async pr() { return null; }, async prs() { return []; } },
  });
  await inbox.store.mutate(s => { s.importedAt = T0; s.lastSeen = at(0); s.primedAt = T0; s.notifiedAt = T0; });
  /** One turn as Paseo writes it: the prompt, the agent's steps, then (at its end) the brief Follow-up appends. */
  const turn = async (n: number, end: "completed" | "failed" = "completed") => {
    timeline.push("user");
    await inbox.turnStarted(main, `t${n}`);
    for (let k = 0; k < 4; k++) timeline.push("step");
    calls.main = { at: Date.parse(at(1)), turnId: `t${n}`, call: ask };
    await inbox.turnEnded(main, end === "completed" ? { kind: "completed" } : { kind: "failed", error: { message: "Synthetic failure" } }, `t${n}`);
    await inbox.idle();
  };
  return { dir, inbox, turn, done: async () => { await quiesce(inbox); await rm(dir, { recursive: true, force: true }); } };
}

/** Every brief row covers only itself and what it was re-written over before the next turn started. */
function assertNoSpan(timeline: Timeline, label: string) {
  const triggers = timeline.rows.filter(r => r.kind === "user").map(r => r.start);
  for (const r of timeline.rows.filter(r => r.kind === "plugin")) {
    assert.ok(!triggers.some(t => t > r.start && t <= r.end), `${label}: brief row ${r.id} (${r.start}-${r.end}) spans a later turn`);
  }
  // The probe's shape: a 3-row whole-turn tail is the newest turn, never the whole history.
  const page = timeline.tailWholeTurns(3);
  assert.ok(page.filter(r => r.kind === "user").length <= 1, `${label}: a whole-turn tail page returned ${page.filter(r => r.kind === "user").length} turns of ${triggers.length}`);
}

test("invariant 392: each turn's brief, superseded by the next turn's, never spans that turn", async () => {
  const timeline = new Timeline(); const s = await service(timeline);
  for (let n = 1; n <= 6; n++) await s.turn(n);
  assert.equal(timeline.rows.filter(r => r.kind === "plugin").length, 6, "one card per turn, each where its turn ended");
  assertNoSpan(timeline, "superseded");
  await s.done();
});

test("invariant 392: a card answered on the card after a later turn started keeps its row where it is", async () => {
  type S = Awaited<ReturnType<typeof service>>;
  const brief = async (s: S) => (await s.inbox.store.snapshot()).entries.main!.brief!;
  for (const [label, move] of [
    ["a reply", async (s: S) => { await s.inbox.briefAction("main", { briefId: (await brief(s)).id, reply: "Use the smaller cache" }); }],
    ["a pick", async (s: S) => { const b = await brief(s); await s.inbox.briefAction("main", { briefId: b.id, decisionId: b.decisions[0]!.id, choice: "A" }); }],
  ] as const) {
    const timeline = new Timeline(); const s = await service(timeline);
    await s.turn(1);
    // A turn the developer didn't start (another agent's message) runs while the card stays open.
    timeline.push("user"); await s.inbox.turnStarted(main, "t2"); timeline.push("step");
    await move(s); await s.inbox.idle();
    assert.equal((await brief(s)).state, "answered", `${label} took effect`);
    timeline.push("step");
    await s.inbox.turnEnded(main, { kind: "canceled", reason: "Synthetic stop" }, "t2"); await s.inbox.idle();
    assertNoSpan(timeline, label);
    await s.done();
  }
});

test("invariant 392: an error card the next turn retires keeps its row where it is", async () => {
  const timeline = new Timeline(); const s = await service(timeline);
  await s.turn(1, "failed");
  await s.turn(2); await s.turn(3);
  assertNoSpan(timeline, "error");
  await s.done();
});

test("invariant 392: sealedStep never asks to re-append a brief once a later turn has started (every event), and changes no stored brief", () => {
  const open = briefSchema.parse({ id: "brief:t1", turnId: "t1", kind: "decision", source: "agent", ask: "Pick a size", at: at(1), decisions: [{ id: "d1", question: "Which?", options: [{ letter: "A", label: "Option A" }, { letter: "B", label: "Option B" }] }], sourceLine: "Agent" });
  const err = { ...open, id: "brief:e1", kind: "error" as const, decisions: [] };
  for (const prev of [open, err]) {
    for (const started of [{ type: "turn_start" } as const, { type: "message", text: "Unrelated" } as const]) {
      const after = sealedStep(prev, started, at(2), null);
      // The seal lives beside the brief: the stored brief is exactly what briefStep alone gives.
      assert.deepEqual(after.brief, briefStep(prev, started, at(2)).brief, `${prev.kind}: ${started.type} changed the stored brief`);
      assert.equal(after.sealed, prev.id);
      assert.ok(!after.appends.some(b => b.id === prev.id), `${prev.kind}: ${started.type} re-appends ${prev.id}`);
      const later = after.brief ?? prev;
      for (const event of [
        { type: "create", id: "brief:t2", turnId: "t2", content: { ...prev, decisions: [] }, flagged: true, seq: 2 },
        { type: "reply" }, { type: "retry" }, { type: "option", decisionId: later.decisions[0]?.id ?? "d", choice: "A" },
        { type: "options", picks: [{ decisionId: later.decisions[0]?.id ?? "d", choice: "B" }] }, { type: "sign_off" }, { type: "done" },
      ] as never[]) {
        const r = sealedStep(later, event, at(3), after.sealed);
        assert.ok(!r.appends.some(b => b.id === prev.id), `${prev.kind}: ${(event as { type: string }).type} after a turn started re-appends ${prev.id}`);
      }
    }
  }
});

/** An answer on turn 1's card; the send itself starts turn 2 (as Paseo does) and only then is confirmed, or not. */
async function answered(send: (starts: () => Promise<void>) => Promise<void>) {
  const timeline = new Timeline(), rows = new Map<string, Brief>(), writes: string[] = []; const s = await service(timeline, rows, writes);
  const starts = async () => { timeline.push("user"); await s.inbox.turnStarted(main, "t2"); timeline.push("step"); };
  const q = await testQueue(s.dir, { deliver: async target => { await send(starts); return target.recipients[0]!; }, arrived: async () => false });
  s.inbox.attachQueue(q.queue);
  await s.turn(1);
  const b = (await s.inbox.brief("main"))!;
  await s.inbox.briefAction("main", { briefId: b.id, decisionId: b.decisions[0]!.id, choice: "A", answerId: "answer-0001" });
  await s.inbox.idle();
  /** What the card's read says of this answer (client/brief.tsx, tests/card-says-sent.test.ts): null, it was sent. */
  const card = async () => ({ delivery: (await s.inbox.unsent("main"))[b.id] ?? null });
  return { ...s, ...q, timeline, rows, writes, id: b.id, card };
}

test("a-card-never-says-sending-for-good: the answer's own turn seals the row before it is confirmed sent; the card still reads sent, now and behind newer cards", async () => {
  const s = await answered(async starts => { await starts(); });
  assert.equal(s.delivered.length, 1, "the answer arrived");
  assert.equal(s.rows.get(s.id)!.delivery?.state, "sending", "the row itself is sealed (invariant 392) and keeps what it had");
  assert.equal((await s.card()).delivery, null, "sent");
  await s.inbox.turnEnded(main, { kind: "canceled", reason: "Synthetic stop" }, "t2"); await s.inbox.idle();
  const written = s.writes.filter(id => id === s.id).length;
  for (let n = 3; n <= 6; n++) await s.turn(n);
  assert.equal(s.writes.filter(id => id === s.id).length, written, "its row is never written again, whatever turns follow");
  assert.notEqual((await s.inbox.brief("main"))!.id, s.id, "a newer card took its place");
  assert.equal((await s.card()).delivery, null, "still sent");
  assertNoSpan(s.timeline, "sent after its turn started");
  await s.done();
});

test("a-card-never-says-sending-for-good: an answer that fails behind a newer card says Failed on its own card, and Retry there sends it", async () => {
  let gone = true;
  const s = await answered(async () => { if (gone) throw new Error("socket closed"); });
  assert.equal((await s.card()).delivery?.state, "retrying", "not confirmed yet");
  await s.turn(3);
  assert.notEqual((await s.inbox.brief("main"))!.id, s.id);
  assert.equal((await s.card()).delivery?.state, "retrying", "a newer card never makes it read as sent");
  const item = s.queue.list().items[0]!;
  Object.assign(item, { state: "failed", reason: "The agent's conversation is gone.", nextAt: null, gone: true });
  assert.deepEqual({ ...(await s.card()).delivery }, { state: "failed", error: "The agent's conversation is gone." });
  const answerId = s.rows.get(s.id)!.answerId!;
  assert.equal(await s.inbox.resumeAnswer("main", "brief:another", answerId), false, "only the card it was given on");
  gone = false;
  assert.equal(await s.inbox.resumeAnswer("main", s.id, answerId), true); await s.inbox.idle();
  assert.equal(s.delivered.length, 1, "the same answer, once");
  assert.equal((await s.card()).delivery, null, "sent");
  assert.equal(await s.inbox.resumeAnswer("main", s.id, answerId), true, "pressed again: it was sent, so nothing goes out"); await s.inbox.idle();
  assert.equal(s.delivered.length, 1);
  assertNoSpan(s.timeline, "failed behind a newer card");
  await s.done();
});
