import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { act, create, createElement, theme, type TestNode } from "./support/render";
import { chipSpoken, labelPx, rowChips, type RowChip } from "../shared/row-chips";
import { optionWords } from "../shared/option-label";
import { answerDraft } from "../shared/questions";

// Invariant 1029 (option-labels-render-one-way): a question's option labels render one way on every surface. Drawn,
// through OptionLabel (client/option-label.tsx: RichText, so the agent's Markdown shows as code and bold); named in
// words (a spoken label, a toast, a cut chip's hover card, a heading, the width a chip fits), through optionWords.
// 2026-12-17, the steps-md render scene: Home's answer chips drew "`30_000` ms | `60_000` ms" with their backticks
// (client/row-chips.tsx drew `<Text>{chip.label}</Text>` since the chips came in, 04e83e7f7), while the question card's
// option rows drew the same labels as code.

const MD = ["`30_000` ms", "**Keep** the `nightly` export"];
const ask = (labels = MD) => ({ id: "Q1", title: "How long should the probe wait?", options: labels.map((label, i) => ({ letter: "AB"[i]!, label, consequence: i ? null : "Uses `retry()` once" })), recommend: "A", answer: null, closed: null });

test("optionWords: an option's words without their marks, one line", () => {
  assert.equal(optionWords("`30_000` ms"), "30_000 ms");
  assert.equal(optionWords("**Keep** the `nightly`\n export"), "Keep the nightly export");
  assert.equal(optionWords("[the docs](https://example.com/docs) first"), "the docs first");
  assert.equal(optionWords("2 * 3 or a lone ` tick"), "2 * 3 or a lone ` tick", "unpaired marks read as typed");
  assert.equal(optionWords("# Keep nightly"), "Keep nightly", "a heading reads as RichText draws it");
  assert.equal(optionWords("**Keep\n\nexport**"), "**Keep export**", "two paragraphs keep their unpaired marks, as drawn");
  assert.equal(optionWords(null), "");
});

test("a chip's spoken name and its fitted width read the label's words, not its marks", () => {
  const picks = rowChips({ key: "question", agentId: null, workspaceId: "acme-1", questions: [ask()] })!.chips.filter((c): c is Extract<RowChip, { kind: "pick" }> => c.kind === "pick");
  for (const c of picks) {
    const spoken = chipSpoken(c, { kind: "question", workspaceId: "acme-1", questionId: "Q1", title: "How long" } as never);
    assert.ok(!/[`*]/.test(spoken), `spoken without marks: ${spoken}`);
    assert.ok(spoken.includes(optionWords(c.label)), spoken);
  }
  assert.equal(labelPx("`30_000` ms", 8), labelPx("30_000 ms", 8), "backticks the chip never draws take no room");
});

test("a note's heading names the option by its words", () => {
  const d = answerDraft({ id: "Q1", options: ask().options }, { choice: "B", words: "", noteOpen: true });
  assert.equal(d.heading, "Note, sent with B · Keep the nightly export");
});

/** Every string a rendered tree draws, joined. */
const drawn = (n: TestNode | string): string => typeof n === "string" ? n : n.children.map(drawn).join("");

test("Home's answer chips draw option labels through OptionLabel: code, never backticks", async () => {
  const { ChipLine } = await import("../client/row-chips");
  const { RichText } = await import("../client/rich-text");
  const chips = rowChips({ key: "question", agentId: null, workspaceId: "acme-1", questions: [ask()] })!;
  let r: ReturnType<typeof create> | null = null;
  await act(() => { r = create(createElement(ChipLine, { s: { key: "question", workspaceId: "acme-1", chips }, theme, layout: "wide", onChip: () => undefined, above: 20 })); });
  try {
    // The line draws its chips once it is measured.
    const line = r!.root.find(n => typeof n.props?.onLayout === "function");
    await act(() => { line.props.onLayout({ nativeEvent: { layout: { width: 72 * 12, height: 28 } } }); });
    const text = drawn(r!.root);
    assert.match(text, /30_000 ms/, text);
    assert.ok(!text.includes("`") && !text.includes("**"), `no raw mark on a chip: ${text}`);
    assert.equal(r!.root.findAllByType(RichText).length, 2, "each option's label is one RichText (OptionLabel)");
    const names = r!.root.findAll(n => typeof n.props?.accessibilityLabel === "string").map(n => n.props.accessibilityLabel as string);
    assert.ok(names.length && names.every(s => !s.includes("`")), names.join(" | "));
  } finally { await act(() => r!.unmount()); }
});

test("the option rows (Needs you, the side panel, the view, Catch up, the brief) draw labels through OptionLabel", async () => {
  const { OptionRow } = await import("../client/option-list");
  const { OptionLabel } = await import("../client/option-label");
  let r: ReturnType<typeof create> | null = null;
  await act(() => { r = create(createElement(OptionRow, { c: theme && (theme as { colors: unknown }).colors, letter: "A", label: MD[0], consequence: "Uses `retry()` once", recommended: true, compact: false, onPress: () => undefined })); });
  try {
    assert.equal(r!.root.findAllByType(OptionLabel).length, 1);
    const text = drawn(r!.root);
    assert.ok(text.includes("30_000 ms") && !text.includes("`"), text);
    const names = r!.root.findAll(n => typeof n.props?.accessibilityLabel === "string").map(n => n.props.accessibilityLabel as string);
    assert.ok(names.some(s => s.startsWith("A. 30_000 ms")) && names.every(s => !s.includes("`")), names.join(" | "));
  } finally { await act(() => r!.unmount()); }
});

// ---------- the class: no surface draws or names an option label another way ----------

/** Expressions that hold a question option's label (or its consequence) on the client. */
const OPTION_FIELD = /\b(?:chip|option|opt|o)\.(?:label|consequence)\b/;
/** Matches that are not a question's option: file, the snippet, why. */
const NOT_AN_OPTION: [string, RegExp, string][] = [
  ["kit.tsx", /\bo\.label\b/, "a Segmented option's label, Follow-up's own copy"],
  ["new.tsx", /\bo\.label\b/, "a Dispatch Host chip's name (invariant 505)"],
  ["row-chips.tsx", /chip\.kind === "signoff" \? READ_WORD : chip\.label/, "an Open-PR or Send chip's label, Follow-up's own copy (shared/row-chips.ts)"],
];
const exempt = (file: string, snippet: string) => NOT_AN_OPTION.some(([f, re]) => f === file && re.test(snippet));

/** Each element's own children (up to its first nested element) for <Text> and <RichText>. */
function drawnFields(source: string): { line: number; snippet: string }[] {
  const out: { line: number; snippet: string }[] = [];
  for (const m of source.matchAll(/<(Text|RichText)\b(?:[^>{]|\{(?:[^{}]|\{[^{}]*\})*\})*>/g)) {
    if (m[0].endsWith("/>")) continue;
    const start = m.index! + m[0].length;
    const end = source.indexOf(`</${m[1]}>`, start);
    if (end < 0) continue;
    const nested = source.slice(start, end).search(/<[A-Z]/);
    const body = source.slice(start, nested >= 0 ? start + nested : end);
    if ((body.match(/\{[\s\S]*?\}/g) ?? []).some(e => OPTION_FIELD.test(e))) out.push({ line: source.slice(0, m.index).split("\n").length, snippet: body.trim().slice(0, 120) });
  }
  return out;
}

/** Option fields put into words some other way: a template literal or a hover card's line, outside optionWords. */
function namedFields(source: string): { line: number; snippet: string }[] {
  const out: { line: number; snippet: string }[] = [];
  const re = /\$\{\s*(?:chip|option|opt|o)\.(?:label|consequence)\b[^}]*\}|\b(?:line|note):\s*(?:chip|option|opt|o)\.(?:label|consequence)\b/g;
  for (const m of source.matchAll(re)) out.push({ line: source.slice(0, m.index).split("\n").length, snippet: source.slice(m.index!, m.index! + 80).split("\n")[0]! });
  return out;
}

test("the scans catch an option label drawn or named another way, and allow OptionLabel and optionWords", () => {
  assert.equal(drawnFields(`<Text numberOfLines={1}>{chip.label}</Text>`).length, 1);
  assert.equal(drawnFields(`<RichText style={s}>{option.label}</RichText>`).length, 1);
  assert.equal(drawnFields(`<OptionLabel plain>{chip.label}</OptionLabel>`).length, 0);
  assert.equal(namedFields("const a = `${chip.letter} · ${chip.label}`;").length, 1);
  assert.equal(namedFields("useLineHover({ line: chip.label, note: chip.consequence })").length, 2);
  assert.equal(namedFields("const a = `${chip.letter} · ${optionWords(chip.label)}`;").length, 0);
});

test("every surface draws option labels through OptionLabel and names them through optionWords", async () => {
  const dir = join(import.meta.dirname, "..", "client");
  const found: string[] = [];
  for (const name of (await readdir(dir)).filter(f => f.endsWith(".tsx") && f !== "option-label.tsx")) {
    const source = await readFile(join(dir, name), "utf8");
    for (const v of [...drawnFields(source), ...namedFields(source)]) if (!exempt(name, v.snippet)) found.push(`${name}:${v.line} ${v.snippet}`);
  }
  assert.deepEqual(found, [], `Draw these with <OptionLabel> and put them in words with optionWords():\n${found.join("\n")}`);
  // The shared option row draws its label prop the same way, so every OptionRow and OptionCard caller does.
  const rows = await readFile(join(dir, "option-list.tsx"), "utf8");
  assert.match(rows, /<OptionLabel\b[^>]*>\{label\}<\/OptionLabel>/, "OptionRow draws its label with OptionLabel");
});
