// A card that reads several drafts redraws on every change to one of them, whatever the clock says (invariant 205's
// store). 2026-12-17, found by the pick-notes scene: "Add note to decision 1" on a two-decision card saved the note as
// open, but the card never drew the field. Root cause: useDrafts took the drafts' change times as its snapshot, so a
// second change in the same millisecond, or under a clock that stands still or steps back (invariant 309), looked like
// no change and the card kept its old render.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { questionSchema } from "../shared/questions";
import { briefSchema } from "../shared/brief";
import { clock, workspace } from "./fixtures";
import { act, colors, create, createElement } from "./support/render";

type Node = { type: unknown; props: Record<string, any> };
const { BriefCard } = await import("../client/brief");
const { forgetDrafts, getDraft, setDraft, useDrafts } = await import("../client/question-draft");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };

const at = new Date(clock).toISOString();
const q = (id: string, text: string) => questionSchema.parse({ id, title: text, question: text, askedBy: "main-agent", askedAt: at, mode: "stop",
  options: [{ letter: "A", label: "First" }, { letter: "B", label: "Second" }] });
const qs = [q("Q1", "Which encoding?"), q("Q2", "Which bucket?")];
const w = workspace({ questions: qs });
const brief = briefSchema.parse({ id: "brief:two", source: "agent", kind: "decision", ask: "Two choices", at, workspaceId: w.id, questionIds: qs.map(x => x.id),
  decisions: qs.map(x => ({ id: x.id, question: x.question, options: x.options })) });
rpc.reply = name => name === "follow.inbox-brief" ? { brief } : null;
const deps = { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => w };

for (const [name, now] of [["a clock that stands still", () => clock], ["a clock that steps back", (() => { let t = clock; return () => (t -= 1000); })()]] as const) {
  test(`drafts redraw: Add note on a two-decision card opens its field under ${name}`, async () => {
    forgetDrafts({ device: true });
    const realNow = Date.now; Date.now = now;
    const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
    let r!: { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };
    const orig = console.error; console.error = () => {};
    try {
      await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(BriefCard, { item: { data: brief }, theme: { colors }, layout: { compact: false }, agentId: "main-agent", deps }))); });
      const all = (f: (n: Node) => boolean) => r.root.findAll(f);
      const press = async (label: RegExp) => { const n = all(x => typeof x.props.onPress === "function" && label.test(String(x.props.accessibilityLabel ?? "")))[0]; assert.ok(n, `a control labelled ${label}`); await act(() => { n.props.onPress(); }); };
      const noteField = () => all(x => typeof x.props.onChangeText === "function" && /^Note for the agent on decision 1, optional$/.test(String(x.props.accessibilityLabel ?? "")));
      await press(/^A: First/);
      assert.equal(noteField().length, 0, "no note before Add note");
      await press(/^Add note to decision 1$/);
      assert.ok(noteField().length > 0, "Add note to decision 1 opens the note field");
      r.unmount();
    } finally { console.error = orig; Date.now = realNow; client.clear(); forgetDrafts({ device: true }); }
  });
}

test("drafts redraw: useDrafts redraws on every change, even two in the same millisecond", async () => {
  forgetDrafts({ device: true });
  const realNow = Date.now; Date.now = () => clock;
  const seen: string[] = [];
  function Reader() { useDrafts(["q:w:Q1", "q:w:Q2"]); const d = getDraft("q:w:Q1"); seen.push(`${d?.choice ?? "-"}/${d?.noteOpen ? "note" : "no-note"}`); return null; }
  let r!: { unmount(): void };
  try {
    await act(async () => { r = create(createElement(Reader, {})); });
    await act(() => { setDraft("q:w:Q1", { choice: "A" }); });
    await act(() => { setDraft("q:w:Q1", { noteOpen: true }); });
    assert.equal(seen.at(-1), "A/note", `the reader saw the open note (renders: ${seen.join(", ")})`);
    r.unmount();
  } finally { Date.now = realNow; forgetDrafts({ device: true }); }
});

test("drafts redraw: a draft dropped by the cap redraws its reader as empty", async () => {
  forgetDrafts({ device: true });
  const { DRAFTS_KEPT } = await import("../shared/question-draft");
  const seen: string[] = [];
  function Reader() { useDrafts(["q:w:old"]); seen.push(getDraft("q:w:old")?.choice ?? "-"); return null; }
  let r!: { unmount(): void };
  try {
    await act(async () => { r = create(createElement(Reader, {})); });
    await act(() => { setDraft("q:w:old", { choice: "A" }, clock); });
    assert.equal(seen.at(-1), "A");
    // Newer drafts past both caps: the old one leaves memory and the device.
    await act(() => { for (let i = 0; i < DRAFTS_KEPT * 2 + 1; i++) setDraft(`q:w:new${i}`, { choice: "B" }, clock + 1000 + i); });
    assert.equal(getDraft("q:w:old"), undefined, "the oldest draft is gone");
    assert.equal(seen.at(-1), "-", `the reader redrew without it (renders: ${seen.slice(-3).join(", ")})`);
    r.unmount();
  } finally { forgetDrafts({ device: true }); }
});
