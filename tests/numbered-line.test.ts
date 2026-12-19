// A screenshot scene that waits for a numbered line as one string ("3. Should archived workspaces stay…") never sees it:
// RichText reads "N. words" as a Markdown list item and draws the number in its own node, apart from the words, so the
// row's text is "3.Should archived…". question-links' ql-timeline timed out on it (2026-12-18), and pick-notes' pn-two
// waited the same way. Scenes match such a line with numberedLine (scripts/numbered-line.mjs); this file checks the
// helper against what RichText draws, and fails on any scene text matcher that spells the number and words as one.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { act, create, createElement } from "./support/render";
import { NUMBERED_LITERAL, numberedLine } from "../scripts/numbered-line.mjs";

type Json = { type: string; props: Record<string, unknown>; children: (Json | string)[] | null };
const { RichText } = await import("../client/rich-text");

async function render(text: string, style: Record<string, unknown>) {
  let r: ReturnType<typeof create> | undefined;
  const orig = console.error; console.error = () => {};
  try { await act(async () => { r = create(createElement(RichText, { style }, text)); }); } finally { console.error = orig; }
  return r!.toJSON() as Json;
}
/** Every node's text as the browser's textContent reads it: its children's text joined with nothing between. */
function texts(n: Json | string, out: string[] = []): string {
  if (typeof n === "string") return n;
  const t = (n.children ?? []).map(k => texts(k, out)).join("");
  out.push(t); return t;
}
const allTexts = (n: Json) => { const out: string[] = []; texts(n, out); return out; };

const WORDS = "Should archived workspaces stay in the sidebar, folded at the bottom?";
// The two ways Follow-up numbers a card's questions: the decision card's bold title (client/brief.tsx) and the chat's
// answered list (client/chat.tsx).
const CALLERS: [string, Record<string, unknown>][] = [
  ["the decision card's title", { fontSize: 14, lineHeight: 20, fontWeight: "600" }],
  ["the chat's answered list", { fontSize: 12, lineHeight: 16 }],
];

for (const [name, style] of CALLERS) test(`numberedLine matches a numbered question as ${name} draws it, the one string doesn't`, async () => {
  const shown = allTexts(await render(`3. ${WORDS}`, style));
  assert.ok(!shown.includes(`3. ${WORDS}`), "no node reads the number and the words as one string");
  assert.ok(shown.some(t => numberedLine(3, WORDS).test(t)), `a row reads as line 3: ${JSON.stringify(shown)}`);
  assert.ok(!shown.some(t => numberedLine(2, WORDS).test(t)), "another number doesn't match");
  assert.ok(!shown.some(t => numberedLine(3, "Should archived workspaces").test(t)), "part of the words doesn't match");
});

test("numberedLine: escapes the words and allows any or no space after the number", () => {
  const re = numberedLine(12, "Ship (now)? Yes.");
  for (const t of ["12.Ship (now)? Yes.", "12. Ship (now)? Yes.", " 12) Ship (now)? Yes. "]) assert.ok(re.test(t), t);
  for (const t of ["12.Ship now? Yes.", "2.Ship (now)? Yes.", "12.Ship (now)? Yes. And more"]) assert.ok(!re.test(t), t);
  assert.ok(NUMBERED_LITERAL.test("2. Where should the export land?"));
  assert.ok(!NUMBERED_LITERAL.test("2,840 rows") && !NUMBERED_LITERAL.test("1.5 s") && !NUMBERED_LITERAL.test("Q2. Which?"));
});

// ---------- every scene's text matchers ----------

const require = createRequire(import.meta.url);
const babel = require("@babel/core");
const traverse = require("@babel/traverse").default;
const FILES = ["scripts/screenshots.mjs", ...readdirSync("scripts/shots").filter(f => f.endsWith(".mjs")).map(f => `scripts/shots/${f}`)];
/** Properties that carry text a scene waits for or filters by. */
const TEXT_KEYS = new Set(["hasText", "wait", "waitFor", "text"]);

/** Each literal a file hands to a text matcher: getByText, a local wrapper around it (`visible`), or a text property. */
function numberedMatchers(file: string, src = readFileSync(file, "utf8")): string[] {
  const ast = babel.parseSync(src, { sourceType: "module", configFile: false, babelrc: false });
  // Local helpers whose body calls getByText (`const visible = (page, text) => page.getByText(text)…`).
  const wrappers = new Set<string>(["getByText"]);
  traverse(ast, {
    VariableDeclarator(p: any) { const init = p.node.init; if (p.node.id.type === "Identifier" && init && /Function/.test(init.type) && src.slice(init.start, init.end).includes("getByText(")) wrappers.add(p.node.id.name); },
    FunctionDeclaration(p: any) { if (p.node.id && src.slice(p.node.start, p.node.end).includes("getByText(")) wrappers.add(p.node.id.name); },
  });
  const literal = (n: any): string | null => n?.type === "StringLiteral" ? n.value : n?.type === "TemplateLiteral" ? n.quasis[0].value.cooked : null;
  const out: string[] = [];
  const hit = (n: any) => { const v = literal(n); if (v !== null && NUMBERED_LITERAL.test(v)) out.push(`${file}:${n.loc.start.line} ${JSON.stringify(v)}`); };
  traverse(ast, {
    CallExpression(p: any) {
      const c = p.node.callee;
      const name = c.type === "Identifier" ? c.name : c.type === "MemberExpression" && !c.computed ? c.property.name : null;
      if (name && wrappers.has(name)) p.node.arguments.forEach(hit);
    },
    ObjectProperty(p: any) { const k = p.node.key; if (!p.node.computed && TEXT_KEYS.has(k.name ?? k.value)) hit(p.node.value); },
  });
  return out;
}

test("no screenshot scene matches a numbered line as one string (scripts/numbered-line.mjs)", () => {
  const found = FILES.flatMap(f => numberedMatchers(f));
  assert.deepEqual(found, [], `use numberedLine(n, words): the number is drawn apart from the words\n${found.join("\n")}`);
});

test("the scan sees the shapes scenes use, and leaves fixture text alone", () => {
  const src = [
    'const visible = (page, text) => page.getByText(text).filter({ visible: true });',
    'await visible(page, "3. Should archived rows fold?").first().waitFor();',
    'await page.getByText(`2. Where should ${what} land?`).waitFor();',
    'const s = { wait: "1) Pick the bucket" };',
    'await page.locator("li").filter({ hasText: "4. Ship it" }).count();',
    'await visible(page, numberedLine(3, "Should archived rows fold?")).first().waitFor();',
    'const steps = ["1. Move the tables first", "2. Switch the writers last"];',
    'await page.getByText("2,840 rows").waitFor();',
  ].join("\n");
  assert.deepEqual(numberedMatchers("scene.mjs", src).map(l => l.split(" ")[0]), ["scene.mjs:2", "scene.mjs:3", "scene.mjs:4", "scene.mjs:5"]);
});
