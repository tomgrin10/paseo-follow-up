// a-send-never-replaces-a-turn, the reply line on a Catch up card: a send first reads the agent, so it takes a moment.
// Send waits meanwhile, and only the words that went are cleared. The "Stopped before it ran" row has one way to close.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme, type TestNode } from "./support/render";
import { unsentWords } from "../shared/send-behavior";
import { needsYou } from "../shared/attention";
import { imageLine } from "../shared/images";
import { clock, workspace } from "./fixtures";

const { NoteRow } = await import("../client/catch-up");
const { ReplyBox } = await import("../client/reply-box");
const { keptImages, ownText } = await import("../client/reply-draft");
const { NeedsYouList } = await import("../client/needs-you");
const { forgetKept } = await import("../client/kept");
const { paseoHost } = await import("./support/native/plugin-client.mjs" as string) as { paseoHost: { set(api: unknown): void } };
const idle = { pendingPermissions: [], status: "idle", subscribe: () => () => {}, refresh: async () => ({ agent: { status: "idle" } }), timeline: { refetch: async () => ({ entries: [] }) }, send: async () => {} };
beforeEach(() => { forgetKept(); paseoHost.set({ agents: { ref: () => idle } }); });

async function mount(el: unknown) {
  let r!: ReturnType<typeof create>;
  const orig = console.error; console.error = () => {};
  try { await act(() => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, el)); }); } finally { console.error = orig; }
  return r;
}

test("two presses send once; words typed while it goes stay, and Send comes back", async () => {
  const sent: string[] = []; let land!: () => void;
  const going = new Promise<void>(resolve => { land = resolve; });
  const handle = { pendingPermissions: [], status: "idle", subscribe: () => () => {}, refresh: async () => ({ agent: { status: "idle" } }),
    timeline: { refetch: async () => ({ entries: [] }) }, send: async (text: string) => { sent.push(text); await going; } };
  paseoHost.set({ agents: { ref: () => handle } });
  const r = await mount(createElement(NoteRow, { theme, compact: false, agentId: "main", workspaceId: "w1", cardKey: "card" }));
  const field = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof n.props.onChangeText === "function")[0]!;
  const button = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof n.props.onPress === "function" && n.props.label === "Send to the agent")[0]!;
  await act(() => { field().props.onChangeText("Check the winter fares"); });
  // Both presses in one frame, before the button could draw as disabled.
  const press = button().props.onPress;
  await act(async () => { press(); press(); });
  assert.deepEqual(sent, ["Check the winter fares"]);
  assert.equal(button().props.disabled, true, "Send waits while it goes");
  await act(() => { field().props.onChangeText("Check the winter fares and the piers"); });
  await act(async () => { land(); await going; });
  assert.equal(field().props.value, "and the piers", "only what was sent is cleared");
  assert.equal(button().props.disabled, false);
  await act(() => r.unmount());
});

for (const draft of [undefined, "main"]) test(`a reply box${draft ? " with a kept draft" : ""} clears only what was sent`, async () => {
  const sent: string[] = []; let land!: () => void;
  const going = new Promise<void>(resolve => { land = resolve; });
  const r = await mount(createElement(ReplyBox, { theme, compact: false, agentName: "Harbour map", hint: null, placeholder: "Reply", target: { kind: "agent", agentId: "main" }, draft, onSend: async (text: string) => { sent.push(text); await going; } }));
  const field = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof n.props.onChangeText === "function")[0]!;
  const button = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof n.props.onPress === "function" && n.props.label === "Send")[0]!;
  await act(() => { field().props.onChangeText("Draw the piers"); });
  await act(async () => { button().props.onPress(); });
  await act(() => { field().props.onChangeText("Draw the piers\nand the night boat"); });
  await act(async () => { land(); await going; });
  assert.deepEqual(sent, ["Draw the piers"]);
  assert.equal(field().props.value, "and the night boat");
  if (draft) assert.equal(ownText(draft), "and the night boat", "and the kept draft holds it");
  await act(async () => { button().props.onPress(); });
  assert.deepEqual(sent, ["Draw the piers", "and the night boat"]);
  assert.equal(field().props.value, "");
  if (draft) assert.equal(ownText(draft), "");
  await act(() => r.unmount());
});

// An image pasted while the send is going didn't go with it, so it stays attached; the one that went is cleared.
for (const box of ["note", "reply box", "reply box with a kept draft"] as const) test(`an image added while a send is going stays: ${box}`, async () => {
  const agentId = `pier-${box.replaceAll(" ", "-")}`, draft = box.endsWith("draft") ? agentId : undefined;
  const sent: string[][] = []; let land!: () => void;
  const going = new Promise<void>(resolve => { land = resolve; });
  const took = async (images: readonly { data: string }[] | undefined) => { sent.push((images ?? []).map(i => i.data)); await going; };
  const r = await mount(box === "note"
    ? createElement(NoteRow, { theme, compact: false, agentId, workspaceId: "w1", cardKey: "card", sendNote: async (n: { images?: { data: string }[] }) => { await took(n.images); return {}; } })
    : createElement(ReplyBox, { theme, compact: false, agentName: "Harbour map", hint: null, placeholder: "Reply", target: { kind: "agent", agentId }, draft, onSend: async (_: string, images?: { data: string }[]) => took(images) }));
  const model = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof (n.props.model as { add?: unknown } | undefined)?.add === "function")[0]!.props.model as { images: { name: string }[]; add(i: unknown[]): Promise<void> };
  const field = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof n.props.onChangeText === "function")[0]!;
  const send = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof n.props.onPress === "function" && n.props.label === (box === "note" ? "Send to the agent" : "Send"))[0]!.props.onPress();
  const paste = (name: string, data: string) => act(async () => { await model().add([{ name, mimeType: "image/png", bytes: 4, read: async () => data }]); });
  const names = () => model().images.map(i => i.name);
  await paste("piers.png", "AAAA");
  await act(() => { field().props.onChangeText("Draw the piers"); });
  await act(async () => { send(); });
  await paste("night-boat.png", "BBBB");
  assert.deepEqual(names(), ["piers.png", "night-boat.png"], "both show while it goes");
  await act(async () => { land(); await going; });
  assert.deepEqual(sent, [["AAAA"]]);
  assert.deepEqual(names(), ["night-boat.png"], "only the image that went is cleared");
  assert.equal(field().props.value, "");
  if (draft) assert.deepEqual(keptImages(draft)?.map(i => i.name), ["night-boat.png"], "and the kept draft holds it");
  await act(() => { field().props.onChangeText("And the night boat"); });
  await act(async () => { send(); });
  assert.deepEqual(sent, [["AAAA"], ["BBBB"]], "and it goes with the next send");
  await act(() => r.unmount());
});

test("unsentWords: what was typed after the send stays; an edit in the middle keeps everything", () => {
  assert.equal(unsentWords("Hello", "Hello"), "");
  assert.equal(unsentWords("Hello\nand more", "Hello"), "and more");
  assert.equal(unsentWords("Hallo there", "Hello"), "Hallo there");
  assert.equal(unsentWords("", "Hello"), "");
});

for (const stopped of [true, false]) test(`the ${stopped ? "stopped" : "undelivered"} message's row: ${stopped ? "Resend and the x, no second way to close it" : "Retry, and Cancel, which stops the retries the x leaves on"}`, async () => {
  const w = workspace({ undelivered: [{ id: "m1", agentId: "main", agentTitle: "Harbour map", state: "failed", reason: stopped ? "Stopped before it ran" : "The host is offline", since: new Date(clock).toISOString(), ...(stopped ? { text: "Add the night boat" } : {}) }] });
  assert.equal(needsYou(w, clock).filter(i => i.kind === "message").length, 1);
  const r = await mount(createElement(NeedsYouList, { workspace: w, theme, compact: true, now: clock, actions: { after: () => {} } }));
  const titles = new Set(r.root.findAll((n: TestNode) => typeof n.props.onPress === "function" && typeof n.props.title === "string").map(n => n.props.title));
  assert.equal(titles.has(stopped ? "Resend" : "Retry"), true); assert.equal(titles.has("Cancel"), !stopped);
  assert.ok(r.root.findAll((n: TestNode) => /^Remove .*: it no longer needs you/.test(String(n.props.accessibilityLabel ?? ""))).length, "the x");
  await act(() => r.unmount());
});

// a-send-never-replaces-a-turn with an image alone (invariant 1221): the plain line goes with it, once, and what was
// typed or attached meanwhile stays.
for (const box of ["note", "reply box"] as const) test(`an image alone goes once, and what was added meanwhile stays: ${box}`, async () => {
  const agentId = `ferry-${box.replaceAll(" ", "-")}`;
  const sent: { text: string; images: string[] }[] = []; let land!: () => void;
  const going = new Promise<void>(resolve => { land = resolve; });
  const took = async (text: string, images?: readonly { data: string }[]) => { sent.push({ text, images: (images ?? []).map(i => i.data) }); await going; };
  const r = await mount(box === "note"
    ? createElement(NoteRow, { theme, compact: false, agentId, workspaceId: "w1", cardKey: "card", sendNote: async (n: { text: string; images?: { data: string }[] }) => { await took(n.text, n.images); return {}; } })
    : createElement(ReplyBox, { theme, compact: false, agentName: "Harbour map", hint: null, placeholder: "Reply", target: { kind: "agent", agentId }, onSend: took }));
  const model = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof (n.props.model as { add?: unknown } | undefined)?.add === "function")[0]!.props.model as { images: { name: string }[]; add(i: unknown[]): Promise<void> };
  const field = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof n.props.onChangeText === "function")[0]!;
  const button = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof n.props.onPress === "function" && n.props.label === (box === "note" ? "Send to the agent" : "Send"))[0]!;
  const paste = (name: string, data: string) => act(async () => { await model().add([{ name, mimeType: "image/png", bytes: 4, read: async () => data }]); });
  assert.equal(button().props.disabled, true, "nothing to send yet");
  await paste("piers.png", "AAAA");
  assert.equal(button().props.disabled, false, "an image alone is enough");
  const press = button().props.onPress;
  await act(async () => { press(); if (box === "note") press(); });
  assert.deepEqual(sent, [{ text: imageLine("message", 1), images: ["AAAA"] }]);
  await paste("night-boat.png", "BBBB");
  await act(() => { field().props.onChangeText("And the night boat"); });
  await act(async () => { land(); await going; });
  assert.equal(field().props.value, "And the night boat");
  assert.deepEqual(model().images.map(i => i.name), ["night-boat.png"]);
  await act(() => r.unmount());
});

// In review of #1221: a send under way when the box turns to another agent settled the wrong one's words.
test("a send that lands after the box turned to another agent clears the first one's draft and leaves the second's", async () => {
  let land!: () => void; const going = new Promise<void>(resolve => { land = resolve; });
  const el = (agentId: string) => createElement(QueryClientProvider, { client }, createElement(ReplyBox, { theme, compact: false, agentName: agentId, hint: null, placeholder: "Reply", target: { kind: "agent", agentId }, draft: agentId, onSend: async () => { await going; } }));
  const client = testQueryClient();
  let r!: ReturnType<typeof create>;
  await act(() => { r = create(el("north-pier")); });
  const field = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof n.props.onChangeText === "function")[0]!;
  const model = () => r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof (n.props.model as { add?: unknown } | undefined)?.add === "function")[0]!.props.model as { images: { name: string }[]; add(i: unknown[]): Promise<void> };
  const paste = (name: string, data: string) => act(async () => { await model().add([{ name, mimeType: "image/png", bytes: 4, read: async () => data }]); });
  await act(() => { field().props.onChangeText("Draw the piers"); });
  await paste("piers.png", "AAAA");
  await act(async () => { r.root.findAll((n: TestNode) => typeof n.type !== "string" && typeof n.props.onPress === "function" && n.props.label === "Send")[0]!.props.onPress(); });
  await act(() => { field().props.onChangeText("Draw the piers\nand the night boat"); });
  await paste("night-boat.png", "BBBB");
  await act(async () => { r.update(el("south-pier")); });
  await act(() => { field().props.onChangeText("Something for the south"); });
  await act(async () => { land(); await going; });
  assert.equal(field().props.value, "Something for the south");
  assert.equal(ownText("south-pier"), "Something for the south");
  assert.equal(ownText("north-pier"), "and the night boat", "only what went is cleared");
  assert.deepEqual(keptImages("north-pier")?.map(i => i.name), ["night-boat.png"]);
  await act(async () => { r.update(el("north-pier")); });
  assert.equal(field().props.value, "and the night boat");
  await act(() => r.unmount());
});
