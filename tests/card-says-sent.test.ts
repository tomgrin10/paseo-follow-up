// a-card-never-says-sending-for-good (invariant 392). 2027-01-01: an answered card in the chat kept "Sending…" although
// the answer had arrived. The row is written "sending"; the answer itself starts the agent's turn, which seals the row,
// so "sent" never reaches it, and the card read the worker only while its row looked open. The real BriefCard here.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryClientProvider, environmentManager } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { briefSchema, type Brief } from "../shared/brief";
import { clock, workspace } from "./fixtures";
import { act, colors, create, createElement } from "./support/render";
import { until } from "./support/until";

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
type Rendered = { root: Node & { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };
const { BriefCard } = await import("../client/brief");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };

// Without a window React Query takes this for a server and never polls.
environmentManager.setIsServer(() => false);

const at = new Date(clock).toISOString();
const w = workspace({});
const row = (patch: Partial<Brief> = {}) => briefSchema.parse({ id: "brief:t1", source: "agent", kind: "action", ask: "Check the reminder emails", at, workspaceId: w.id, questionIds: [], decisions: [],
  state: "answered", outcome: "Done", outcomeAt: at, answerId: "answer-0001", delivery: { state: "sending", error: null }, ...patch });
const newer = row({ id: "brief:t2", state: "open", outcome: null, outcomeAt: null, answerId: null, delivery: null });
const deps = { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => w };
const clients: QueryClient[] = [];
test.after(() => { for (const c of clients) c.clear(); });

/** The card on this row; `says` is the worker's answer to its read, and `reads` how often it was asked. */
async function card(t: TestContext, data: Brief, says: () => unknown) {
  const calls: { name: string; input: any }[] = [];
  rpc.reply = (name, input) => { calls.push({ name, input }); return name === "follow.inbox-brief" ? says() : name === "follow.brief-action" ? { brief: null } : null; };
  t.mock.timers.enable({ apis: ["setInterval"] });
  let r!: Rendered; const client = clients[clients.push(testQueryClient({ defaultOptions: { queries: { retry: false } } })) - 1]!;
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(BriefCard, { item: { data }, theme: { colors }, layout: { compact: false }, agentId: "a1", deps } as never))) as never; });
  // Every read answered, and what it said drawn.
  const settle = () => act(async () => { await until(() => !client.isFetching() && !client.isMutating(), "the card's reads"); await new Promise(r => setTimeout(r, 0)); });
  await settle();
  const button = (label: RegExp) => r.root.findAll(n => typeof n.type === "string" && typeof n.props.onPress === "function" && label.test(String(n.props.accessibilityLabel ?? "")))[0];
  return { calls, reads: () => calls.filter(c => c.name === "follow.inbox-brief").length, button,
    words: () => r.root.findAll(n => n.type === "Text").flatMap(n => n.children.filter(c => typeof c === "string")).join(" "),
    wait: async (ms: number) => { await act(async () => { t.mock.timers.tick(ms); }); await settle(); },
    press: async (label: RegExp) => { await act(async () => { button(label)!.props.onPress({}); }); await settle(); },
    done: () => act(() => r.unmount()) };
}

test("a-card-never-says-sending-for-good: a row left at Sending reads sent from the worker, whichever card is the agent's now, and asks no more", async t => {
  for (const brief of [row({ delivery: null }), newer, null]) {
    const c = await card(t, row(), () => ({ brief, unsent: {} }));
    assert.doesNotMatch(c.words(), /Sending/); assert.equal(c.reads(), 1);
    await c.wait(120_000);
    assert.equal(c.reads(), 1, "nothing is pending, so nothing is polled");
    await c.done(); t.mock.timers.reset();
  }
});

test("a-card-never-says-sending-for-good: while it is on its way the card says so and looks again; then it reads sent", async t => {
  let sent = false;
  const c = await card(t, row(), () => ({ brief: newer, unsent: sent ? {} : { "brief:t1": { state: "sending", error: null } } }));
  assert.match(c.words(), /Sending/);
  sent = true; await c.wait(5_000);
  assert.doesNotMatch(c.words(), /Sending/);
  const reads = c.reads(); await c.wait(120_000); assert.equal(c.reads(), reads);
  await c.done();
});

test("a-card-never-says-sending-for-good: a send that failed behind a newer card shows Failed with Retry, and Retry reads again", async t => {
  let unsent: Record<string, unknown> = { "brief:t1": { state: "failed", error: "The conversation is gone." } };
  const c = await card(t, row(), () => ({ brief: newer, unsent }));
  assert.match(c.words(), /Failed/); assert.match(c.words(), /The conversation is gone/);
  const reads = c.reads(); await c.wait(120_000); assert.equal(c.reads(), reads, "a failed one waits for the press");
  unsent = {}; await c.press(/Retry|same answer/i);
  assert.deepEqual(c.calls.find(x => x.name === "follow.brief-action")?.input, { agentId: "a1", briefId: "brief:t1", answerId: "answer-0001" });
  assert.doesNotMatch(c.words(), /Failed/, "sent again: the card follows without a new row");
  await c.done();
});

test("a-card-never-says-sending-for-good: a worker that can't be read, or an older one, leaves the row as it is; a settled row never asks", async t => {
  for (const says of [() => { throw new Error("unreachable"); }, () => ({ brief: newer })]) {
    const c = await card(t, row(), says); assert.match(c.words(), /Sending/); await c.done(); t.mock.timers.reset();
  }
  for (const delivery of [null, { state: "cancelled" as const, error: "The agent was archived." }]) {
    const c = await card(t, row({ delivery }), () => ({ brief: newer, unsent: {} })); assert.equal(c.reads(), 0); await c.done(); t.mock.timers.reset();
  }
});
