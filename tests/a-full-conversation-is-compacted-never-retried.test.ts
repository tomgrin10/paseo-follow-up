// a-full-conversation-is-compacted-never-retried: a conversation longer than its model can read refuses every prompt, so
// Retry can only fail again. The card compacts it instead and sends what was refused: none lost, none twice. When Smart
// Session does it by itself there is no card. a-refused-message-is-told: an agent whose message was refused hears it once.
// The world below is a made-up Paseo: one agent whose chat fills up, /compact that empties it. All names are invented.
import test from "node:test";
import assert from "node:assert/strict";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";
import { FullConversations, LOOK_MS } from "../server/full-conversations";
import { adviceOnly, briefSchema, pickBrief } from "../shared/brief";
import { COMPACT_MAX_MS, compactionResult, refusedMessages, RESUME_TEXT, RETRY_TEXT, sentAgainFor, SMART_GRACE_MS, smartCompaction, smartHandles, type RowEntry } from "../shared/full-conversation";
import { conversationFull, sameError } from "../shared/full-words";
import type { QueueItem } from "../shared/queue";
import { messageSender } from "../shared/message-sender";
import { buildHome, lineWidth } from "../shared/home";
import { sectionOf } from "../shared/inbox";
import { cannedNow, gatewayWith } from "./support/full-conversation";
import { testQueue } from "./support/queue";
import { testStore, tempDir } from "./support/store-temp-dir";
import { quiesce } from "./support/queue";

const FULL = "Prompt is too long";
const OLD_WORDS = "Compaction failed · conversation could not be reduced below the context limit";
const START = Date.parse("2026-12-20T09:00:00.000Z");
type T = { after(fn: () => unknown): void };
type Smart = { version: 1; handlesFull?: boolean; handlesFullFor?: string[]; items: Record<string, unknown>[] };

/** `compact`: what /compact does here. "repeats": it works, and Claude Code repeats its answer to an earlier failed one behind it. "codex": it runs outside any turn. "codex-fails": as Codex shows a failed one, completed and then the error. */
async function world(t: T, o: { compact?: "works" | "fails" | "codex" | "codex-fails" | "words" | "hangs" | "says-failed" | "repeats"; canCompact?: boolean; smart?: Smart; provider?: string; holdsAgents?: boolean } = {}) {
  const dir = await tempDir(t, "full-");
  const base = (id: string, title: string, workspaceId: string) => ({ id, title, workspaceId, parentAgentId: null, status: "idle", archivedAt: null, updatedAt: new Date(START).toISOString(), lastUserMessageAt: null, requiresAttention: false, attentionReason: null, provider: o.provider ?? "claude" }) as unknown as AgentInfo;
  const agents = [base("map", "Harbour map", "w1"), base("tides", "Tide tables", "w2"), base("fares", "Winter fares", "w3")];
  const rows: RowEntry[] = []; let full = false, compact = o.compact ?? "works", turn = 0, live: string | null = null;
  const sent: { to: string; text: string; id: string; from?: string; by?: string }[] = [];
  /** `holdsAgents`: Paseo takes another agent's message at once and hands it over when the running turn ends. */
  const held: (() => Promise<void>)[] = [];
  /** The next /compact: "late" shows in the chat only on `go`; "throws" fails its first send. */
  const late: { on: false | "late" | "throws"; go: () => Promise<void> } = { on: false, go: async () => undefined };
  /** A prompt that fails with this, though there is room. */
  const refuses = new Map<string, string>();
  const smart: { file: Smart | null } = { file: o.smart ?? null };
  const say = (text: string, turnId?: string) => rows.push({ item: { type: "assistant_message", text }, turnId });
  const q = await testQueue(dir, { start: START, deliver: async (target, text, messageId, by, _images, from) => {
    const to = target.recipients[0]!;
    sent.push({ to, text, id: messageId, ...(from ? { from } : {}), ...(by ? { by } : {}) });
    if (to === "map" && text === "/compact" && late.on) {
      const how = late.on; late.on = false; late.go = () => receive(text, { messageId, from });
      if (how === "throws") throw new Error("socket hang up");
      return to;
    }
    if (to === "map" && o.holdsAgents && from) held.push(() => receive(text, { messageId, from }));
    else if (to === "map") await receive(text, { messageId, from });
    return to;
  } });
  const now = () => START + q.timers.now;
  const directory = { agents: async () => agents, workspaces: async () => agents.map(a => ({ id: a.workspaceId!, name: a.title! })), agent: async (id: string) => agents.find(a => a.id === id) ?? null,
    tail: async () => rows.slice(-20).map(r => r.item), turnItems: async (_: string, id: string | null) => rows.filter(r => r.turnId === id).map(r => r.item), clearAttention: async () => undefined } as unknown as Directory;
  const none = async () => false;
  const inbox: Inbox = testStore(Inbox, dir, { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory, guard: async () => null, now, settleMs: 1, settleStepMs: 1,
    sources: { ledger: async () => (await inbox.store.snapshot()).ledger, defer: none, session: none, schedule: none },
    briefs: { sink: async () => undefined, call: async () => null, pr: async () => null } as never,
    full: { smart: async p => smartHandles(smart.file, p), canCompact: async () => o.canCompact ?? true, look: () => follower.look() } });
  await inbox.store.mutate(s => { const at = new Date(START - 60_000).toISOString(); s.importedAt = at; s.lastSeen = at; s.primedAt = at; s.notifiedAt = at; });
  const deps = { compacting: () => inbox.compactingAgents(), held: (id: string, turnId: string | null, ids: string[]) => inbox.compactionHeld(id, turnId, ids),
    settle: (id: string, turnId: string | null, failed?: { reason: string | null }) => inbox.compactionOver(id, turnId, "claude", failed),
    entries: async () => [...rows], smart: async () => smart.file, queue: q.queue, now, timers: q.timers,
    agent: async (id: string) => { const a = agents.find(a => a.id === id); return a ? { status: a.status, turnId: id === "map" ? live : null, title: a.title, workspaceId: a.workspaceId, archived: !!a.archivedAt } : null; } };
  let follower = new FullConversations(deps);
  q.queue.register("message", { resolve: async (item: QueueItem) => { const w = await follower.waits(item); return w ? { defer: w } : { target: { workspaceId: null, recipients: [item.ref.agentId!] } }; }, project: async () => undefined } as never);
  q.queue.onSent = items => follower.sent(items);
  inbox.attachQueue(q.queue);
  t.after(async () => { follower.stop(); await quiesce(inbox); });

  let lateError: (write: () => void) => unknown = write => write();
  /** What the agent does with a prompt: the chat's rows, then the turn's end as index.server.ts handles it. */
  async function receive(text: string, p: { messageId: string; from?: string }): Promise<void> {
    const turnId = `t${++turn}`, agentText = p.from !== undefined;
    const row = agentText ? { type: "tool_call", name: "agent_message", callId: `paseo-agent-message:${p.messageId}`, status: "completed", agentMessage: { event: "message", text, sender: { id: p.from } } } : { type: "user_message", text, messageId: p.messageId };
    const outOfTurn = text === "/compact" && compact.startsWith("codex");
    rows.push({ item: row, ...(outOfTurn ? {} : { turnId }) });
    if (outOfTurn) {
      rows.push({ item: { type: "compaction", status: "completed" } });
      if (compact === "codex") full = false; else await lateError(() => say(`[System Error] ${FULL}\n\ncode: invalid_request`));
      return;
    }
    live = turnId;
    await inbox.turnStarted(agents[0]! as never, turnId);
    let outcome: { kind: "completed" } | { kind: "failed"; error: { message: string } } = { kind: "completed" };
    if (text === "/compact" && compact === "hangs") return;
    if (text === "/compact" && compact === "repeats") { full = false; rows.push({ item: { type: "compaction", status: "loading" }, turnId }, { item: { type: "compaction", status: "completed" }, turnId }); say(OLD_WORDS, turnId); }
    else if (text === "/compact" && compact === "works") { full = false; rows.push({ item: { type: "compaction", status: "completed" }, turnId }); }
    else if (text === "/compact" && compact === "says-failed") say("Error during compaction: Could not compact", turnId);
    else if (text === "/compact" && compact === "words") { full = false; say("There is room again.", turnId); }
    else if (full) { say(`[System Error] ${FULL}`, turnId); outcome = { kind: "failed", error: { message: FULL } }; }
    else if (refuses.has(text)) { say(`[System Error] ${refuses.get(text)}`, turnId); outcome = { kind: "failed", error: { message: refuses.get(text)! } }; }
    else say(`Did: ${text}`, turnId);
    live = null;
    await ended(outcome, turnId);
  }
  async function ended(outcome: { kind: "completed" } | { kind: "failed"; error: { message: string } }, turnId: string) {
    await inbox.turnEnded(agents[0]! as never, outcome, turnId);
    await follower.turnEnded("map", { turnId, outcome });
    if (outcome.kind === "failed") await follower.tell("map", outcome.error.message, (await inbox.compactingAgents()).length ? "again" : conversationFull(outcome.error.message) ? "person" : "check");
  }
  const settle = async () => { for (let i = 0; i < 6; i++) { await inbox.idle(); await follower.look(); await q.queue.idle(); } };
  const pass = async (ms: number) => { const until = q.timers.now + ms; while (q.timers.pending.length && q.timers.now + q.timers.pending[0]! <= until) { await q.timers.fire(); await settle(); } };
  const card = async () => (await inbox.store.snapshot()).entries.map?.brief ?? null;
  /** What the agent did, by its own answers. */
  const did = () => rows.map(r => (r.item as { text?: string }).text ?? "").filter(x => x.startsWith("Did: ")).map(x => x.slice(5));
  return { late, refuses, did, handOver: async () => { for (const h of held.splice(0)) await h(); }, inbox, q, sent, compactIds: (id: string) => follower.compactIds(id), rows, smart, agents, receive, ended, settle, pass, now, card, entry: async () => (await inbox.store.snapshot()).entries.map!,
    fill: () => { full = true; }, empty: () => { full = false; }, errorLater: () => { let write = () => {}; lateError = w => { write = w; }; return () => write(); }, setCompact: (c: NonNullable<typeof compact>) => { compact = c; },
    press: async () => { const b = (await card())!; await inbox.briefAction("map", { briefId: b.id, move: "retry", answerId: "a-press" + b.id }); await settle(); },
    reload: () => { follower.stop(); follower = new FullConversations(deps); },
    toMap: () => sent.filter(s => s.to === "map").map(s => s.text), notices: (id: string) => sent.filter(s => s.to === id).map(s => s.text) };
}
/** A good turn, then three refused messages: the developer's, an agent's, the developer's again. */
async function stuck(w: Awaited<ReturnType<typeof world>>) {
  await w.receive("Draw the harbour.", { messageId: "m0" });
  // The developer has read that turn's own card.
  await w.inbox.store.mutate(s => { const e = s.entries.map!; e.needs = null; e.brief = null; });
  w.fill();
  await w.receive("Add the night boat.", { messageId: "m1" });
  await w.receive("The tides changed on pier 7.", { messageId: "m2", from: "tides" });
  await w.receive("And the winter hours.", { messageId: "m3" });
  await w.settle();
}

test("the providers' own words for a full conversation; a usage limit, a rate limit and an output limit are other errors", () => {
  for (const m of [FULL, "API Error: 400 prompt is too long: 212411 tokens > 200000 maximum", "prompt_too_long", "Input is too long for requested model.",
    "Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying.", "Your input exceeds the context window of this model. Please adjust your input and try again.",
    "This model's maximum context length is 128,000 tokens. However, your messages resulted in 130112 tokens.", "context_length_exceeded", "The input token count (1100000) exceeds the maximum number of tokens allowed (1048576).",
    "input length and `max_tokens` exceed context limit: 199000 + 8000 > 200000"]) assert.equal(conversationFull(m), true, m);
  assert.equal(conversationFull("Turn failed", "contextWindowExceeded"), true, "Codex's code alone");
  for (const m of ["You've hit your usage limit.", "Claude AI usage limit reached|1766230000", "API error 529 · overloaded_error", "Rate limit reached for tokens per minute", "Claude's response exceeded the 32000 output token maximum", "File name too long", "The context window opened", ""]) assert.equal(conversationFull(m), false, m);
});

test("the card compacts instead of retrying, then sends every refused message once, in order, as who wrote it", async t => {
  const w = await world(t);
  await stuck(w);
  const b = (await w.card())!;
  assert.equal(b.ask, "The conversation is full, so the agent can't read new messages.");
  assert.deepEqual(b.moves.map(m => m.label), ["Compact and continue", "Copy error"]);
  const before = w.toMap().length;
  await w.press(); await w.pass(60_000);
  assert.deepEqual(w.toMap().slice(before), ["/compact", "Add the night boat.", "The tides changed on pier 7.", "And the winter hours."]);
  const again = w.sent.filter(s => s.text === "The tides changed on pier 7.");
  assert.deepEqual(again.map(s => [s.from, s.by]), [["tides", "agent:tides"]], "still the agent's words, never the developer's");
  assert.deepEqual(w.rows.map(r => (r.item as { text?: string }).text).filter(x => x?.startsWith("Did:")), ["Did: Draw the harbour.", "Did: Add the night boat.", "Did: The tides changed on pier 7.", "Did: And the winter hours."]);
  assert.equal((await w.entry()).compacting ?? null, null);
  assert.equal((await w.card())!.state === "open" && (await w.card())!.kind === "error", false, "no error card left");
  await w.pass(3_600_000);
  assert.equal(w.toMap().length, before + 4, "nothing goes a second time later");
});

test("a message goes only once the one before it shows in the chat: Paseo may hold an agent's until the turn ends", async t => {
  const texts = (w: Awaited<ReturnType<typeof world>>) => w.toMap().slice(1);
  const w = await world(t, { holdsAgents: true });
  await stuck(w); await w.press(); await w.pass(20_000);
  assert.deepEqual(texts(w), ["Add the night boat.", "The tides changed on pier 7."], "sent, but not in the chat yet");
  await w.handOver(); await w.settle(); await w.pass(20_000);
  assert.deepEqual(texts(w), ["Add the night boat.", "The tides changed on pier 7.", "And the winter hours."]);
  const lost = await world(t, { holdsAgents: true });
  await stuck(lost); await lost.press(); await lost.pass(300_000);
  assert.deepEqual(texts(lost).slice(2), ["And the winter hours."], "one that never shows doesn't hold the rest for good");
});

const THREE = ["Add the night boat.", "The tides changed on pier 7.", "And the winter hours."];
/** An earlier job, and a /compact that worked, before the conversation filled again. */
async function compactedBefore(w: Awaited<ReturnType<typeof world>>) { await w.receive("First job.", { messageId: "e0" }); await w.receive("/compact", { messageId: "e1" }); await stuck(w); }

test("only this press's own /compact counts: an earlier good one in the chat releases nothing", async t => {
  for (const how of [false, "late", "throws"] as const) {
    const w = await world(t);
    await compactedBefore(w); w.late.on = how;
    await w.press(); await w.pass(20_000);
    if (how === "late") { assert.deepEqual(w.toMap(), ["/compact"], "nothing goes while it is on its way"); await w.late.go(); }
    await w.pass(300_000);
    assert.deepEqual(w.did(), ["First job.", "Draw the harbour.", ...THREE], String(how));
    assert.equal((await w.card())?.kind === "error" && (await w.card())!.state === "open", false);
  }
});

test("only this press's own /compact counts: an earlier failed try drops nothing of the next", async t => {
  const w = await world(t, { compact: "fails" });
  await stuck(w); await w.press(); await w.pass(60_000);
  w.setCompact("works"); w.late.on = "late"; await w.press(); await w.pass(20_000);
  assert.deepEqual(w.did(), ["Draw the harbour."]);
  await w.late.go(); await w.pass(120_000);
  assert.deepEqual(w.did(), ["Draw the harbour.", ...THREE]);
});

test("a /compact turn that completes but says it failed is a failure: the card says so, and nobody is told twice", async t => {
  const w = await world(t, { compact: "says-failed" });
  await stuck(w); await w.press(); await w.pass(120_000);
  assert.deepEqual(w.toMap(), ["/compact"]);
  assert.match((await w.card())!.ask, /compacting it failed/); assert.equal((await w.card())!.mono, "Error during compaction: Could not compact");
  assert.deepEqual((await w.entry()).needs!.reasons.map(r => r.reason), ["error"], "the agent didn't finish anything");
  assert.equal(w.notices("tides").length, 1);
  w.setCompact("works"); await w.press(); await w.pass(60_000);
  assert.deepEqual(w.did(), ["Draw the harbour.", ...THREE]);
});

test("a message refused again for another reason keeps its card, and the ones after it wait until a turn works", async t => {
  const w = await world(t);
  await stuck(w); w.refuses.set(THREE[0]!, "The map service is down");
  await w.press(); await w.pass(120_000);
  assert.deepEqual(w.did(), ["Draw the harbour."]); assert.deepEqual(w.toMap(), ["/compact", THREE[0]]);
  const b = (await w.card())!;
  assert.equal(b.state, "open"); assert.match(b.ask, /The map service is down/); assert.equal(b.moves[0]!.label, "Retry the turn");
  await w.press(); await w.pass(120_000);
  assert.deepEqual(w.did(), ["Draw the harbour.", RETRY_TEXT, THREE[1], THREE[2]]);
});

test("full again after the first one: the next try sends it and the ones still waiting, in order", async t => {
  const w = await world(t);
  await stuck(w); w.refuses.set(THREE[0]!, FULL);
  await w.press(); await w.pass(60_000);
  assert.match((await w.card())!.ask, /The conversation is full, so/);
  w.refuses.clear(); await w.press(); await w.pass(120_000);
  assert.deepEqual(w.did(), ["Draw the harbour.", ...THREE]);
  assert.equal(w.q.queue.list({ agentId: "map" }).items.length, 0, "nothing left behind");
});

test("a message refused between the press and its /compact goes with the others, and makes no card", async t => {
  const w = await world(t);
  await stuck(w); w.late.on = "late"; await w.press();
  await w.receive("One more pier.", { messageId: "m4", from: "fares" }); await w.settle();
  assert.equal((await w.card())!.state, "answered"); assert.match(w.notices("fares")[0]!, /is being compacted/);
  await w.late.go(); await w.pass(120_000);
  assert.deepEqual(w.did(), ["Draw the harbour.", ...THREE, "One more pier."]);
});

test("a /compact given up on: one still queued never runs; one that works after all still brings the messages", async t => {
  const w = await world(t);
  await compactedBefore(w); w.late.on = "late"; await w.press(); await w.pass(COMPACT_MAX_MS + 2 * LOOK_MS);
  assert.equal((await w.card())!.mono, "It didn't start."); assert.deepEqual(w.toMap(), ["/compact"]);
  await w.late.go(); await w.pass(120_000);
  assert.deepEqual(w.did(), ["First job.", "Draw the harbour.", ...THREE]);
  const q = await world(t);
  await stuck(q); q.late.on = "throws"; await q.press();
  const own = q.q.queue.list({ agentId: "map" }).items.find(i => i.text === "/compact")!;
  assert.ok(own, "its first send failed, so it waits for another");
  q.q.timers.now += COMPACT_MAX_MS; await q.settle();
  assert.equal(q.q.queue.list({ agentId: "map" }).items.length, 0, "its messages and its /compact went together");
});

test("an old Retry isn't sent again, and with nothing refused the agent is told to pick up", async t => {
  const w = await world(t);
  await w.receive("Draw the harbour.", { messageId: "m0" }); w.fill();
  await w.receive(RETRY_TEXT, { messageId: "r1" }); await w.settle();
  await w.press(); await w.pass(60_000);
  assert.deepEqual(w.toMap(), ["/compact", RESUME_TEXT]);
});

test("Codex's failed /compact reads completed with the error behind it: nothing is sent, and the next try still finds every message", async t => {
  for (const late of [false, true]) {
    const w = await world(t, { compact: "codex-fails" });
    await stuck(w);
    const write = late ? w.errorLater() : null;
    await w.press();
    assert.deepEqual(w.toMap(), ["/compact"], "completed alone isn't success yet");
    write?.(); await w.pass(60_000);
    assert.deepEqual(w.toMap(), ["/compact"]);
    const b = (await w.card())!;
    assert.equal(b.state, "open"); assert.match(b.ask, /compacting it failed/);
    w.setCompact("codex"); await w.press(); await w.pass(60_000);
    assert.deepEqual(w.toMap(), ["/compact", "/compact", "Add the night boat.", "The tides changed on pier 7.", "And the winter hours."]);
  }
});

test("a reload at any point loses nothing and sends nothing twice", async t => {
  const w = await world(t, { compact: "hangs" });
  await stuck(w);
  await w.press(); w.reload(); await w.settle(); w.reload(); await w.settle();
  assert.deepEqual(w.toMap(), ["/compact"], "one compaction, the rest still held");
  // The compaction ends while the worker is away.
  w.rows.push({ item: { type: "compaction", status: "completed" }, turnId: "t5" }); w.setCompact("works");
  w.reload(); await w.settle(); await w.pass(60_000);
  // `hangs` left the agent full in this world; what matters is what was sent.
  assert.deepEqual(w.toMap().slice(0, 2), ["/compact", "Add the night boat."]);
});

test("Codex compacts outside any turn: its chat row is enough", async t => {
  const w = await world(t, { compact: "codex", provider: "codex" });
  await stuck(w); await w.press(); await w.pass(60_000);
  assert.deepEqual(w.toMap(), ["/compact", "Add the night boat.", "The tides changed on pier 7.", "And the winter hours."]);
});

test("a compaction that fails says so once, sends nothing, and a second try still finds every message", async t => {
  const w = await world(t, { compact: "fails" });
  await stuck(w); await w.press(); await w.pass(60_000);
  const b = (await w.card())!;
  assert.equal(b.ask, "The conversation is full, and compacting it failed."); assert.equal(b.mono, FULL);
  assert.match(b.context!, /Start a new agent/); assert.deepEqual(b.moves.map(m => m.label), ["Copy error", "Compact again"]);
  assert.deepEqual(w.toMap(), ["/compact"]);
  w.setCompact("works"); await w.press(); await w.pass(60_000);
  assert.deepEqual(w.toMap(), ["/compact", "/compact", "Add the night boat.", "The tides changed on pier 7.", "And the winter hours."]);
});

test("an agent that answers has room again, whatever its chat shows of a compaction: the messages go", async t => {
  const w = await world(t, { compact: "words" });
  await stuck(w); await w.press(); await w.pass(60_000);
  assert.deepEqual(w.toMap(), ["/compact", "Add the night boat.", "The tides changed on pier 7.", "And the winter hours."]);
});

test("a stopped prompt's error on the /compact turn is about an earlier message: the compaction goes on, and the messages follow", async t => {
  const w = await world(t, { compact: "hangs" });
  await stuck(w); await w.press();
  const stopped = "prompt_check: the turn was stopped before its prompt was checked", turnId = w.rows.at(-1)!.turnId!;
  assert.deepEqual(w.toMap(), ["/compact"]);
  w.rows.push({ item: { type: "assistant_message", text: `[System Error] ${stopped}` }, turnId });
  await w.ended({ kind: "failed", error: { message: stopped } }, turnId); await w.settle(); await w.pass(20_000);
  assert.ok((await w.entry()).compacting, "still compacting"); assert.deepEqual(w.toMap(), ["/compact"], "nothing goes before there is room");
  w.setCompact("works"); w.empty(); w.rows.push({ item: { type: "compaction", status: "completed" }, turnId });
  await w.pass(60_000);
  assert.deepEqual(w.did(), ["Draw the harbour.", ...THREE]);
  assert.equal((await w.card())?.kind === "error" && (await w.card())!.state === "open", false, "no error card");
});

test("a stopped prompt's error behind a completed compaction says nothing about it: the provider's own error does, in either order", () => {
  const row = (text: string): RowEntry => ({ item: { type: "assistant_message", text } });
  const note = row("[System Error] prompt_check: the turn was stopped before its prompt was checked"), real = row(`[System Error] ${FULL}`);
  const chat = (...behind: RowEntry[]): RowEntry[] => [{ item: { type: "user_message", text: "/compact", messageId: "c1" } }, { item: { type: "compaction", status: "completed" } }, ...behind];
  for (const behind of [[note, real], [real, note]]) assert.deepEqual(compactionResult(chat(...behind), ["c1"]), { state: "failed", reason: FULL });
  assert.deepEqual(compactionResult(chat(note), ["c1"]), { state: "done", sure: false }, "alone it is read once more");
  assert.deepEqual(compactionResult(chat(note, row("There is room again.")), ["c1"]), { state: "done", sure: true });
});

test("a refused message too long for the queue doesn't stop the compaction: its beginning goes, and says it was cut", async t => {
  const w = await world(t); w.fill();
  await w.receive("Harbour log.\n".repeat(4_000).trim(), { messageId: "m1" }); await w.receive("And the winter hours.", { messageId: "m2" });
  await w.settle(); await w.press(); await w.pass(60_000);
  const [compact, cut, next] = w.toMap();
  assert.equal(compact, "/compact"); assert.match(cut!, /^Harbour log\.[^]*51,999 characters, too long to send again whole/); assert.equal(next, "And the winter hours.");
  assert.equal((await w.entry()).compacting ?? null, null);
});

test("a compaction Follow-up can't start comes back as a card, never Compacting… for good", async t => {
  const w = await world(t); await stuck(w);
  w.q.queue.enqueueOnce = async () => { throw new Error("no space left on device"); };
  await w.press(); await w.pass(COMPACT_MAX_MS + 60_000);
  assert.equal((await w.entry()).compacting ?? null, null); assert.equal((await w.card())!.state, "open");
});

test("a /compact that worked with the answer to an earlier failed one repeated behind it: it worked, and every message goes", async t => {
  const w = await world(t, { compact: "says-failed" });
  await stuck(w); await w.press(); await w.pass(60_000);
  assert.match((await w.card())!.ask, /compacting it failed/);
  w.setCompact("repeats"); await w.press(); await w.pass(60_000);
  assert.deepEqual(w.did(), ["Draw the harbour.", ...THREE]);
  assert.equal((await w.entry()).compacting ?? null, null);
  assert.equal((await w.card())?.kind === "error" && (await w.card())!.state === "open", false, "no error card");
});

test("behind a completed compaction only a real error row says it failed; with none completed, the provider's words do", () => {
  const row = (text: string): RowEntry => ({ item: { type: "assistant_message", text } }), ask: RowEntry = { item: { type: "user_message", text: "/compact", messageId: "c1" } };
  const done: RowEntry = { item: { type: "compaction", status: "completed" } }, loading: RowEntry = { item: { type: "compaction", status: "loading" } };
  const result = (...rows: RowEntry[]) => compactionResult([ask, ...rows], ["c1"]);
  assert.deepEqual(result(loading, done, row(OLD_WORDS)), { state: "done", sure: false }, "read once more, for an error may still come");
  assert.deepEqual(result(done, row(OLD_WORDS), row(`[System Error] ${FULL}`)), { state: "failed", reason: FULL });
  assert.deepEqual(result(done, row(OLD_WORDS), row("There is room again.")), { state: "done", sure: true });
  assert.deepEqual(result(loading, row(OLD_WORDS)), { state: "failed", reason: OLD_WORDS });
});

test("a compaction that never ends comes back as a card", async t => {
  const w = await world(t, { compact: "hangs" });
  await stuck(w); await w.press(); await w.pass(COMPACT_MAX_MS + 2 * LOOK_MS);
  assert.equal((await w.card())!.mono, "It didn't finish."); assert.deepEqual(w.toMap(), ["/compact"]);
});

test("a card that only advises a new agent has no main button: Follow-up can't start one, and Copy error isn't the advice", () => {
  const of = (error: Parameters<typeof pickBrief>[0]["error"]) => adviceOnly(pickBrief({ error } as Parameters<typeof pickBrief>[0]));
  assert.equal(of({ message: FULL, full: { canCompact: true, tried: true } }), true); assert.equal(of({ message: FULL, full: { canCompact: false } }), true);
  assert.equal(of({ message: FULL, full: { canCompact: true } }), false); assert.equal(of({ message: "socket hang up", again: true }), false); assert.equal(of({ message: "socket hang up" }), false);
});

test("a provider that can't compact gets no button that can't work, and says what to do", async t => {
  const w = await world(t, { canCompact: false });
  await stuck(w);
  const b = (await w.card())!;
  assert.deepEqual(b.moves.map(m => m.kind), ["copy_error"]); assert.match(b.context!, /can't compact.*Start a new agent in this workspace/);
});

test("Smart Session compacts it by itself: no card, a quiet Compacting…, and Follow-up sends nothing", async t => {
  const w = await world(t, { smart: { version: 1, handlesFull: true, handlesFullFor: ["claude"], items: [] } });
  await stuck(w);
  assert.equal(await w.card(), null); assert.equal((await w.entry()).needs, null);
  const at = new Date(w.now()).toISOString();
  w.smart.file!.items.push({ agentId: "map", origin: "full", state: "sending", createdAt: at });
  await w.pass(SMART_GRACE_MS * 3);
  const row = (await w.inbox.list()).rows.find(r => r.agentId === "map")!;
  assert.equal(row.compacting, true); assert.equal(sectionOf(row, w.now()), null);
  const home = buildHome({ rows: [row], tracked: [], paseo: [{ id: "w1", name: "Harbour map" }] as never, now: w.now() });
  const line = JSON.stringify(home); assert.match(line, /"group":"running"/, "under Working before its turn starts too"); assert.match(line, /Compacting…/);
  assert.equal(await w.card(), null, "still no card past the grace: it is under way");
  Object.assign(w.smart.file!.items[0]!, { state: "sent", confirmedAt: at });
  await w.pass(60_000);
  assert.equal((await w.entry()).compacting ?? null, null); assert.equal(await w.card(), null); assert.deepEqual(w.toMap(), []);
});

test("Smart Session's /compact that completes but says it failed: only the card, never also Finished", async t => {
  const w = await world(t, { compact: "says-failed", smart: { version: 1, handlesFull: true, handlesFullFor: ["claude"], items: [] } });
  await stuck(w);
  const record: Record<string, unknown> = { agentId: "map", origin: "full", state: "sending", createdAt: new Date(w.now()).toISOString() };
  w.smart.file!.items.push(record);
  await w.receive("/compact", { messageId: "smart-1" }); await w.settle();
  assert.equal((await w.entry()).needs, null, "still being judged"); assert.ok((await w.entry()).compacting);
  assert.match(w.notices("tides")[0]!, /sent again once that has worked/, "no promise that it works");
  Object.assign(record, { state: "failed", error: "Compaction failed" });
  await w.pass(LOOK_MS * 2);
  assert.match((await w.card())!.ask, /compacting it failed/);
  assert.deepEqual((await w.entry()).needs!.reasons.map(r => r.reason), ["error"]);
  assert.deepEqual(w.toMap(), []);
});

test("Smart Session hears which /compact was Follow-up's, for a day and after a reload, and whether there is a card", async t => {
  const w = await world(t);
  await stuck(w);
  assert.deepEqual(w.compactIds("map"), []);
  assert.deepEqual([await w.inbox.showsCard("map"), await w.inbox.showsCard("nobody")], [true, false]);
  await w.press(); await w.pass(60_000);
  const own = w.sent.filter(s => s.text === "/compact").map(s => s.id);
  assert.equal(own.length, 1);
  w.reload();
  assert.deepEqual(w.compactIds("map"), own, "the id Paseo has it under");
  assert.deepEqual(w.compactIds("tides"), []);
  w.q.timers.now += 86_400_001;
  assert.deepEqual(w.compactIds("map"), [], "a day later");
  w.agents[0]!.parentAgentId = "helm"; w.agents.push({ ...w.agents[0]!, id: "helm", parentAgentId: null });
  assert.equal(await w.inbox.showsCard("map"), false, "a subagent's shows on its parent's card");
});

test("Smart Session that never starts isn't excused by a /compact from before the conversation filled", async t => {
  const w = await world(t, { smart: { version: 1, handlesFull: true, handlesFullFor: ["claude"], items: [] } });
  await compactedBefore(w); await w.pass(SMART_GRACE_MS + 2 * LOOK_MS);
  assert.deepEqual((await w.card())!.moves.map(m => m.label), ["Compact and continue", "Copy error"]);
});

test("Smart Session that never starts, fails, or doesn't cover the provider leaves the card", async t => {
  const on = { version: 1 as const, handlesFull: true, handlesFullFor: ["claude"], items: [] };
  const silent = await world(t, { smart: structuredClone(on) });
  await stuck(silent); assert.equal(await silent.card(), null); await silent.pass(SMART_GRACE_MS + LOOK_MS);
  assert.deepEqual((await silent.card())!.moves.map(m => m.label), ["Compact and continue", "Copy error"]);
  const fails = await world(t, { smart: structuredClone(on) });
  await stuck(fails); fails.smart.file!.items.push({ agentId: "map", origin: "full", state: "failed", error: "The compaction timed out.", createdAt: new Date(fails.now()).toISOString() });
  await fails.pass(LOOK_MS);
  assert.equal((await fails.card())!.mono, "The compaction timed out."); assert.equal((await fails.card())!.moves[0]!.kind, "copy_error");
  const other = await world(t, { smart: structuredClone(on), provider: "codex" });
  await stuck(other); assert.equal((await other.card())!.moves[0]!.label, "Compact and continue", "at once");
});

test("a-refused-message-is-told: the agent that wrote it hears it once, with the reason and what happens next", async t => {
  const w = await world(t);
  await stuck(w); await w.pass(60_000);
  const [notice, ...more] = w.notices("tides");
  assert.deepEqual(more, [], "once, though a later message failed too");
  assert.match(notice!, /^Follow-up notice: your message to "Harbour map" wasn't read\./); assert.match(notice!, /Prompt is too long/); assert.match(notice!, /The tides changed on pier 7\./); assert.match(notice!, /Don't send it again/);
  assert.equal(messageSender(notice!).kind, "follow-up", "never the developer's words");
  assert.deepEqual(w.notices("fares"), []);
  await w.press(); await w.pass(60_000);
  assert.equal(w.notices("tides").length, 1);
});

test("a-refused-message-is-told: any failed turn; not an archived agent, and not a message the agent worked on", async t => {
  const w = await world(t);
  const row = (id: string, from: string, text: string, turnId: string): RowEntry => ({ turnId, item: { type: "tool_call", name: "agent_message", callId: `paseo-agent-message:${id}`, agentMessage: { event: "message", text, sender: { id: from } } } });
  w.rows.push(row("a1", "fares", "Use the new fares.", "x1"), { turnId: "x1", item: { type: "tool_call", name: "Read" } }, row("a2", "tides", "Tides are in.", "x2"), { turnId: "x2", item: { type: "assistant_message", text: "[System Error] API error 529" } });
  await w.ended({ kind: "failed", error: { message: "API error 529" } }, "x2"); await w.settle(); await w.pass(60_000);
  assert.deepEqual(w.notices("fares"), []); assert.match(w.notices("tides")[0]!, /API error 529[\s\S]*Look at that agent before you send it again/);
  w.agents[2]!.archivedAt = "2026-12-20T08:00:00.000Z";
  w.rows.push(row("a3", "fares", "Once more.", "x3"));
  await w.ended({ kind: "failed", error: { message: "API error 529" } }, "x3"); await w.settle(); await w.pass(60_000);
  assert.deepEqual(w.notices("fares"), []);
});

test("any error that comes back the same after Retry stops offering it first; another error, or one after a good turn, doesn't", async t => {
  const w = await world(t);
  const fail = async (message: string, id: string) => { await w.ended({ kind: "failed", error: { message } }, id); return (await w.card())!.moves.map(m => m.label); };
  const retry = async () => { const b = (await w.card())!; await w.inbox.briefAction("map", { briefId: b.id, move: "retry", answerId: `r-${b.id}` }); };
  assert.deepEqual(await fail("Tool schema invalid (req_abc123)", "y1"), ["Retry the turn", "Copy error"]);
  await retry();
  assert.deepEqual(await fail("Tool schema invalid (req_def456)", "y2"), ["Copy error", "Retry anyway"]);
  await retry();
  assert.deepEqual(await fail("Connection reset", "y3"), ["Retry the turn", "Copy error"]);
  await retry(); w.q.timers.now += 1_000;
  await w.ended({ kind: "completed" }, "y4"); w.q.timers.now += 1_000;
  assert.deepEqual(await fail("Connection reset", "y5"), ["Retry the turn", "Copy error"]);
  assert.equal(sameError("a 1", "a 2"), true); assert.equal(sameError(null, null), false);
});

test("rows: refused messages stop at the agent's last work, and a schedule, /compact and Follow-up's batch aren't anyone's", () => {
  const u = (text: string, messageId: string): RowEntry => ({ item: { type: "user_message", text, messageId } });
  const err: RowEntry = { item: { type: "assistant_message", text: FULL } };
  assert.deepEqual(refusedMessages([u("old", "1"), err, { item: { type: "assistant_message", text: "Done." } }, u("a", "2"), err, u("/compact", "3"), err, u("Follow-up batch 1", "4"), err, u("<paseo-system>\nfire\n</paseo-system>", "5"), err, u("a", "2"), u("b", "6")]).map(m => m.text), ["a", "b"]);
  const marked = sentAgainFor("tides", "Tide tables", "Pier 7 moved.");
  assert.equal(messageSender(marked).kind, "follow-up");
  assert.deepEqual(refusedMessages([u(marked, "7"), err]).map(m => [m.text, m.by, m.from]), [[marked, "agent:tides", null]], "refused twice, still attributed, still not lost");
  const onBehalf = "Follow-up answer Q4: A\nAnswered by Tide tables (agent tides) for the developer.";
  assert.equal(refusedMessages([u(onBehalf, "8")])[0]!.by, "agent:tides", "another agent's answer never becomes the developer's");
  assert.equal(compactionResult([u("/compact", "9"), { item: { type: "compaction", status: "loading" } }]).state, "running");
  const done = { item: { type: "compaction", status: "completed" } }, error = { item: { type: "assistant_message", text: `[System Error] ${FULL}` } };
  assert.deepEqual(compactionResult([u("/compact", "9"), done]), { state: "done", sure: false });
  assert.deepEqual(compactionResult([u("/compact", "9"), done, error]), { state: "failed", reason: FULL });
  assert.deepEqual(compactionResult([u("/compact", "9"), done, u("Next.", "10"), error]), { state: "done", sure: true }, "a later message's error isn't the compaction's");
  assert.deepEqual(refusedMessages([u("One.", "1"), error, u("/compact", "2"), done, error]).map(m => m.text), ["One."], "a compaction that failed read nothing");
  assert.deepEqual(refusedMessages([u("One.", "1"), error, u("/compact", "2"), done, u("Two.", "3"), error]).map(m => m.text), ["Two."]);
  const smartRow = (x: object) => smartCompaction({ items: [{ agentId: "map", origin: "full", createdAt: new Date(START).toISOString(), ...x }] }, "map", START);
  assert.deepEqual(smartRow({ state: "failed", error: "It stayed full.", confirmedAt: null }), { state: "failed", reason: "It stayed full." });
  assert.deepEqual(smartRow({ state: "failed", error: "Not sent for 6 hours.", confirmedAt: new Date(START + 1).toISOString() }), { state: "done" }, "it compacted; what came after is told in the chat");
  for (const said of ["Error during compaction: Could not compact", "Compaction failed \u00b7 attached media exceeds size limits", "Conversation too long \u00b7 /clear to start fresh", "No messages to compact", "[Error] Failed to compact context: summarizer failed"]) {
    const m = { item: { type: "assistant_message", text: said } };
    assert.deepEqual(compactionResult([u("/compact", "9"), m]), { state: "failed", reason: said }, said);
    assert.deepEqual(refusedMessages([u("One.", "1"), error, u("/compact", "2"), m]).map(x => x.text), ["One."], said);
  }
  assert.deepEqual(compactionResult([u("/compact", "8"), done, u("Next.", "9")], ["10"]), { state: "none" }, "another /compact isn't this one");
  assert.deepEqual(compactionResult([u("/compact", "9"), { item: { type: "assistant_message", text: "Failed to compact context: no thread" } }]), { state: "failed", reason: "Failed to compact context: no thread" });
});

test("an agent's resent message names it when Paseo can't, and goes under its name when Paseo can", async () => {
  for (const provenance of [true, false]) {
    const g = gatewayWith({ provenance, sender: { id: "tides", title: "Tide tables" } });
    await g.gateway.deliverTo({ workspaceId: null, recipients: ["map"] }, "Pier 7 moved.", "m1", "agent:tides", undefined, "tides");
    assert.equal(g.sends[0]!.options.sourceAgentId, provenance ? "tides" : undefined);
    assert.equal(g.sends[0]!.text, provenance ? "Pier 7 moved." : sentAgainFor("tides", "Tide tables", "Pier 7 moved."));
  }
});

test("a card saved by this version still reads in an older one: no new move, only a field it ignores", () => {
  const c = pickBrief({ error: { message: FULL, full: { canCompact: true } } } as never);
  assert.deepEqual(c.moves.map(m => m.kind), ["retry", "copy_error"]);
  assert.equal(briefSchema.parse({ ...c, id: "brief:t1", at: cannedNow }).full?.canCompact, true);
});

test("Home gives a short line the room its letters take: Compacting\u2026 is never cut beside an empty rail", () => {
  // Measured in Arial at 12 px: 76.
  assert.ok(lineWidth("Compacting\u2026") >= 76, String(lineWidth("Compacting\u2026")));
  assert.ok(lineWidth("Compacting\u2026", 1.25) >= 95);
  const long = "Main agent is working on 2 repairs in the billing service";
  assert.equal(lineWidth(long), Math.ceil((long.length + 1) * 5.6), "a long line keeps the average, so the chips keep their room");
});
