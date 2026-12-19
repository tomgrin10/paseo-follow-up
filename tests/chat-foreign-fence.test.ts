// #683: another plugin's chat card (an assistant reply whose fenced block a plugin's timeline transformer turns into a
// card) showed in the Chat section as a code box. Follow-up can't run another plugin's renderers, and never parses
// another plugin's fence format; only Paseo's <AgentChat> draws them. Until Follow-up's body draws such a reply through a
// one-message component from Paseo, the full Chat section hands its body to <AgentChat> for an agent whose read replies carry a fenced
// block in a language Follow-up has no meaning for; the peek stays text. All data here is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as ce } from "react";
import { CODE_LANGS, chatBodyDrawer, hasForeignFence, turnHasForeignFence } from "../shared/foreign-fence";
import { until } from "./support/until";
import { act, colors, create } from "./support/render";

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
type Rendered = { root: Node & { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void; update(e: unknown): void };
const host = await import("./support/native/plugin-client.mjs" as string) as { paseoHost: { set(api: unknown): void }; rpc: { reply: (name: string, input: unknown) => unknown } };
const uiStub = await import("./support/native/plugin-ui.mjs" as string) as { setHostChat(c?: { agentChat?: unknown; timelineMessage?: unknown }): void };
const { resetTurnCache } = await import("../client/turn-view");
const { RecentSteps } = await import("../client/agent-card");
const textOf = (n: unknown): string => typeof n === "string" ? n : n && typeof n === "object" && "children" in n ? ((n as Node).children ?? []).map(textOf).join("") : "";

const CARD_REPLY = "Here is the run.\n\n```sparkline\nweek 3 4 9 2\n```";
const CODE_REPLY = "The fix:\n\n```ts\nexport const retries = 3;\n```";

test("a fence in a code language is Follow-up's; any other language may be another plugin's card", () => {
  assert.equal(hasForeignFence(CARD_REPLY), true);
  assert.equal(hasForeignFence(CODE_REPLY), false);
  assert.equal(hasForeignFence("```\nplain\n```"), false);
  assert.equal(hasForeignFence("~~~Diff\n+a\n~~~"), false, "case and tildes");
  assert.equal(hasForeignFence("Use ``` inline, not a fence."), false);
  assert.equal(hasForeignFence("no fences here"), false);
  for (const lang of ["ts", "python", "bash", "json", "diff", "yaml", "sql"]) assert.ok(CODE_LANGS.has(lang), lang);
  assert.equal(turnHasForeignFence({ rows: [{ kind: "you", text: CARD_REPLY }], empty: false }), false, "only the agent's replies count");
  assert.equal(turnHasForeignFence({ rows: [{ kind: "reply", text: CODE_REPLY }, { kind: "reply", text: CARD_REPLY }], empty: false }), true);
  assert.equal(hasForeignFence("Folded:\n\n<details open><summary>Run</summary>\n\n```sparkline\nweek 1 2\n```\n\n</details>"), true, "inside details");
  assert.equal(hasForeignFence("> Quoted:\n>\n> ```sparkline\n> week 1 2\n> ```"), true, "inside a quote");
  assert.equal(hasForeignFence("> ```ts\n> const a = 1;\n> ```"), false, "a quoted code fence is still code");
});

test("chatBodyDrawer: Paseo's chat only on a host with AgentChat, for a foreign fence", () => {
  assert.equal(chatBodyDrawer({ hostAgentChat: true, foreignFence: true }), "paseo");
  assert.equal(chatBodyDrawer({ hostAgentChat: false, foreignFence: true }), "ours");
  assert.equal(chatBodyDrawer({ hostAgentChat: true, foreignFence: false }), "ours");
});

const { useInChatSection } = await import("../client/host-chat");
const embedded: { agentId: string; composer: unknown; inSection: boolean }[] = [];
const AgentChatStub = (p: { agentId: string; composer?: unknown; testID?: string }) => { embedded.push({ agentId: p.agentId, composer: p.composer, inSection: useInChatSection() }); return ce("View", { testID: p.testID ?? "agent-chat" }); };

async function renderChat(agentId: string, reply: string, chat: { agentChat?: unknown }, opts: { running?: boolean } = {}) {
  resetTurnCache(); embedded.length = 0; uiStub.setHostChat(chat);
  // A running agent is read live from its timeline; a closed one from its saved turn.
  const live = { status: "running", refresh: async () => null, current: () => ({ status: "running" }),
    timeline: { refetch: async () => ({ entries: [{ seqStart: 1, item: { type: "user_message", text: "Show the week." } }, { seqStart: 2, item: { type: "assistant_message", text: reply } }] }) } };
  host.paseoHost.set({ agents: { ref: () => opts.running ? live : { status: "closed", refresh: async () => null, current: () => null } } });
  host.rpc.reply = name => name === "follow.agent-turn" ? { turn: { rows: [{ kind: "you", text: "Show the week." }, { kind: "reply", text: reply }], empty: false }, at: "2026-03-03T08:58:00Z" } : null;
  let r: Rendered | undefined;
  const orig = console.error; console.error = () => {};
  try {
    await act(() => { r = create(ce(RecentSteps as never, { agentId, name: "Main agent", theme: { colors }, compact: false, steps: 6, place: "home" } as never)); });
    await act(() => until(() => textOf(r!.root).includes("Show the week") || embedded.length > 0, "the chat to read", 5_000));
  } catch (e) { await done(r); throw e; } finally { console.error = orig; }
  return r!;
}
/** Every render ends here, on success or failure: unmounted inside act, the host's chat reset. */
async function done(r: Rendered | undefined) {
  if (r) await act(() => { r.unmount(); });
  uiStub.setHostChat();
}

test("the Chat section hands a reply with a foreign fence to Paseo's chat, without its composer", async () => {
  const r = await renderChat("a-card", CARD_REPLY, { agentChat: AgentChatStub });
  try {
  assert.ok(embedded.some(e => e.agentId === "a-card"), "AgentChat drew the agent's chat");
  assert.ok(embedded.every(e => e.composer === false), "never with its composer");
  assert.ok(embedded.every(e => e.inSection), "its timeline items know they're in the Chat section");
  // Paseo's chat adds rows Follow-up's body doesn't draw: its agent line (fixed above the list, repeating the card's
  // header) and empty space under the turn footer. The section crops both inside its own box, at the old steady height,
  // so the reply opens in view without making the section taller (#1008's renders and DOM probe).
  const { stepsHeight, PASEO_CHAT_TOP, PASEO_CHAT_TAIL } = await import("../client/agent-card") as unknown as { stepsHeight(r: number, c: boolean): number; PASEO_CHAT_TOP: number; PASEO_CHAT_TAIL: number };
  const box = r.root.findAll(n => !!n.props?.dataSet && "followPaseoChat" in n.props.dataSet)[0];
  const h = stepsHeight(6, false);
  assert.equal(box?.props.style.height, h, "the old steady height");
  assert.equal(box?.props.style.overflow, "hidden", "crops inside its own box");
  const inner = (box as unknown as { findAll(f: (n: Node) => boolean): Node[] }).findAll(n => n !== box && typeof n.props?.style?.marginTop === "number")[0];
  assert.equal(inner?.props.style.marginTop, -PASEO_CHAT_TOP, "the agent line sits above the box");
  assert.equal(inner?.props.style.height, h + PASEO_CHAT_TOP + PASEO_CHAT_TAIL, "the empty tail sits below it");
  assert.ok(PASEO_CHAT_TOP > 0 && PASEO_CHAT_TAIL > 0);
  assert.ok(!textOf(r.root).includes("week 3 4 9 2"), "the fence source is not drawn as a code box");
  } finally { await done(r); }
});

test("a running agent's switch leaves no frozen running dot: Follow-up stops reading, so it can't know when it ends", async () => {
  const r = await renderChat("a-live", CARD_REPLY, { agentChat: AgentChatStub }, { running: true });
  try {
    await act(() => until(() => embedded.length > 0, "Paseo's chat to draw", 5_000));
    const dots = r.root.findAll(n => n.props?.style?.width === 6 && n.props?.style?.borderRadius === 3);
    assert.equal(dots.length, 0, "no running dot once Paseo's chat draws the body");
  } finally { await done(r); }
});

test("an agent of another host: Paseo's chat is given that host", async () => {
  const fleet = await import("../client/fleet") as unknown as { setTestOwnerHost?: (f: ((agentId: string) => string | null) | null) => void };
  assert.ok(fleet.setTestOwnerHost, "a seam for the owning host");
  const seen: unknown[] = [];
  const Stub = (p: { agentId: string; hostId?: string }) => { seen.push(p.hostId); embedded.push({ agentId: p.agentId, composer: false, inSection: true }); return ce("View", {}); };
  fleet.setTestOwnerHost!(id => id === "a-away" ? "host-b" : null);
  try {
    const r = await renderChat("a-away", CARD_REPLY, { agentChat: Stub });
    try { assert.ok(seen.length > 0 && seen.every(h => h === "host-b"), "the owning host"); } finally { await done(r); }
    seen.length = 0;
    const r2 = await renderChat("a-home", CARD_REPLY, { agentChat: Stub });
    try { assert.ok(seen.length > 0 && seen.every(h => h === undefined), "a local agent keeps the installation default"); } finally { await done(r2); }
  } finally { fleet.setTestOwnerHost!(null); }
});

test("a code fence or an older Paseo keeps Follow-up's own body", async () => {
  for (const [id, reply, chat] of [
    ["a-code", CODE_REPLY, { agentChat: AgentChatStub }],
    ["a-old", CARD_REPLY, {}],
  ] as const) {
    const r = await renderChat(id, reply, chat);
    try {
      assert.equal(embedded.length, 0, `${id}: AgentChat not mounted`);
      assert.ok(textOf(r.root).includes("Show the week"), `${id}: Follow-up's body drew the read`);
    } finally { await done(r); }
  }
});

test("Follow-up's turn-end card draws nothing inside the Chat section's embedded chat", async () => {
  const { contributeBrief } = await import("../client/brief");
  const { InChatSection } = await import("../client/host-chat");
  let Component!: (p: unknown) => unknown;
  contributeBrief({ addTimelineRenderer: (r: { Component: typeof Component }) => { Component = r.Component; return () => {}; } } as never, {} as never);
  let r!: Rendered;
  await act(() => { r = create(ce(InChatSection.Provider, { value: true }, ce(Component as never, { item: { kind: "x" }, theme: { colors }, layout: "desktop" } as never))); });
  try { assert.equal(r.root.findAll(() => true).filter(n => typeof n.type === "string").length, 0, "nothing drawn"); }
  finally { await act(() => { r.unmount(); }); }
});

test("the crop box can't be scrolled by code: a scrollIntoView inside the chat never shows the cropped tail", async () => {
  const { holdCrop } = await import("../client/host-chat") as unknown as { holdCrop(n: unknown): () => void };
  const listeners: Record<string, () => void> = {};
  const node = { style: { overflow: "hidden" } as Record<string, string>, scrollTop: 0, scrollLeft: 0,
    addEventListener: (k: string, f: () => void) => { listeners[k] = f; }, removeEventListener: (k: string) => { delete listeners[k]; } };
  const stop = holdCrop(node);
  assert.equal(node.style.overflow, "clip", "clip, which no script can scroll");
  node.scrollTop = 52; node.scrollLeft = 4; listeners.scroll?.();
  assert.equal(node.scrollTop, 0, "a browser without clip is put back");
  assert.equal(node.scrollLeft, 0);
  stop(); assert.equal(listeners.scroll, undefined);
  assert.doesNotThrow(() => holdCrop(null)(), "native: no DOM node, nothing to do");
});

test("a reply longer than the cap keeps its foreign fence: the fold marks it before cutting", async () => {
  const { foldTurn, REPLY_CHARS } = await import("../shared/turn");
  const long = "```sparkline\nweek 5 6\n```\n\n" + "Notes on the run. ".repeat(Math.ceil(REPLY_CHARS / 9));
  const turn = foldTurn([{ type: "user_message", text: "Show the week." }, { type: "assistant_message", text: long }] as never, false);
  const reply = turn.rows.find(r => r.kind === "reply") as { text: string };
  assert.ok(!reply.text.includes("```sparkline"), "the cap cut the fence from the text");
  assert.equal(turnHasForeignFence(turn), true, "still known");
  const plain = foldTurn([{ type: "user_message", text: "Go." }, { type: "assistant_message", text: "```ts\nconst a = 1;\n```\n" + "x ".repeat(REPLY_CHARS) }] as never, false);
  assert.equal(turnHasForeignFence(plain), false, "a code fence stays code");
});

test("a cut reply keeps its uncut classification, false included: a capped code block never reads as a foreign fence", async () => {
  const { foldTurn, REPLY_CHARS } = await import("../shared/turn");
  // A four-backtick ts block whose tail quotes a three-backtick fence: the cap cuts the outer opener, so the kept tail
  // alone parses as a foreign fence, while the whole reply is code.
  const body = "const pad = 7;\n".repeat(Math.ceil(REPLY_CHARS / 10));
  const whole = "````ts\n" + body + "// in a reply:\n```sparkline\nweek 8 1\n```\n````";
  assert.equal(hasForeignFence(whole), false, "the whole reply is code");
  const turn = foldTurn([{ type: "user_message", text: "Show the block." }, { type: "assistant_message", text: whole }] as never, false);
  const reply = turn.rows.find(r => r.kind === "reply") as { text: string; foreign?: boolean };
  assert.ok(!reply.text.includes("````ts"), "the cap cut the outer opener");
  assert.equal(hasForeignFence(reply.text), true, "the kept text alone would read as foreign");
  assert.equal(reply.foreign, false, "the uncut classification is kept");
  assert.equal(turnHasForeignFence(turn), false, "and it wins");
  // A reply read back from a saved turn over JSON keeps the false too.
  assert.equal(turnHasForeignFence(JSON.parse(JSON.stringify(turn))), false);
  // An uncut reply has no stored classification: its text decides.
  assert.equal(turnHasForeignFence({ rows: [{ kind: "reply", text: CARD_REPLY }], empty: false }), true);
});

test("switching from a handed-off agent to an ordinary one never mounts Paseo's chat for the ordinary one", async () => {
  const r = await renderChat("a-handed", CARD_REPLY, { agentChat: AgentChatStub });
  try {
    await act(() => until(() => embedded.some(e => e.agentId === "a-handed"), "Paseo's chat for the first agent", 5_000));
    host.rpc.reply = name => name === "follow.agent-turn" ? { turn: { rows: [{ kind: "you", text: "Check the queue." }, { kind: "reply", text: CODE_REPLY }], empty: false }, at: "2026-04-11T06:17:00Z" } : null;
    embedded.length = 0;
    await act(() => { (r as unknown as { update(e: unknown): void }).update(ce(RecentSteps as never, { agentId: "a-plain", name: "Main agent", theme: { colors }, compact: false, steps: 6, place: "home" } as never)); });
    await act(() => until(() => textOf(r.root).includes("Check the queue"), "the second agent's read", 5_000));
    assert.deepEqual(embedded.map(e => e.agentId), [], "AgentChat never mounted for the ordinary agent, not even for one commit");
  } finally { await done(r); }
});
