// Invariant `copy-looks-like-paseo`. 2026-12-22, the developer on a card's code block, whose Copy was a worded button in
// a bar of its own: "why is the copy button huge", "Just make it look like how it looks in paseo's code blocks".
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { act, create, createElement, type TestNode } from "./support/render";
import type { Block } from "../shared/cards";

const { Platform, StyleSheet } = await import("react-native");
const { BlockView } = await import("../client/card-blocks");
const { RichText } = await import("../client/rich-text");
const { CopyText } = await import("../client/copy-text");
const { TypeScaleRoot } = await import("../client/type-scale");

const colors = { surface0: "#101010", surface1: "#181818", surface2: "#222222", foreground: "#eeeeee", foregroundMuted: "#999999", border: "#333333", accent: "#3377ff", accentForeground: "#ffffff", statusSuccess: "#33aa55", statusWarning: "#ccaa33", statusDanger: "#cc4444" };
const theme = { colors } as never;
const TEXT = "npm run menu\nnpm run prices";
const card = (block: object) => (compact: boolean) => createElement(BlockView, { block: { type: "code", text: TEXT, ...block } as Block, ctx: { workspaceId: "w1", theme, compact, width: compact ? 360 : 700, stale: false, changed: [] } as never });
const fence = () => createElement(RichText, { markdown: colors as never }, `Run this:\n\n\`\`\`\n${TEXT}\n\`\`\``);
const flat = (n: TestNode, state?: object) => StyleSheet.flatten(typeof n.props.style === "function" ? n.props.style(state ?? {}) : n.props.style) as unknown as Record<string, unknown>;
const host = (n: TestNode) => typeof n.type === "string";

/** Draws on a surface of this form factor; `mouse`: whether the device can hover. */
async function drawn(el: (compact: boolean) => unknown, o: { compact: boolean; mouse: boolean }, run: (at: { root: TestNode; copy: () => TestNode; box: () => TestNode }) => Promise<void>) {
  const was = Platform.OS, g = globalThis as { matchMedia?: unknown }, had = g.matchMedia;
  Platform.OS = "web";
  g.matchMedia = (q: string) => ({ matches: /none|coarse/.test(q) ? !o.mouse : o.mouse, addEventListener() {}, removeEventListener() {} });
  let r: ReturnType<typeof create> | undefined;
  try {
    await act(async () => { r = create(createElement(TypeScaleRoot, { theme: undefined, layout: { compact: o.compact } }, el(o.compact))); });
    const root = r!.root;
    await run({
      root,
      copy: () => { const found = root.findAll(n => host(n) && /^(Copy code|Copied)$/.test(String(n.props.accessibilityLabel)) && typeof n.props.onPress === "function"); assert.equal(found.length, 1, "one Copy"); return found[0]!; },
      box: () => { const found = root.findAll(n => host(n) && typeof n.props.onMouseEnter === "function"); assert.equal(found.length, 1, "the block is what reveals it"); return found[0]!; },
    });
  } finally { await act(async () => { r?.unmount(); }); Platform.OS = was; g.matchMedia = had; }
}
const glyph = (n: TestNode) => n.findAll(x => host(x) && /^(Copy|Check)$/.test(String(x.props.name)))[0]!.props;
/** The place the button stands: its own box or the corner around it. */
const corner = (n: TestNode) => { for (let p: TestNode | null = n; p; p = p.parent) if (host(p) && flat(p).position === "absolute") return flat(p); return null; };

const WAYS = { "a card's code": card({}), "a card's code with a language": card({ lang: "ts" }), "a fence": fence };

for (const [name, el] of Object.entries(WAYS)) test(`${name}: Paseo's icon in Paseo's place, no bar and no word`, async () => {
  for (const [compact, frame, size, inset] of [[false, 20, 14, 9], [true, 44, 20, 0]] as const) await drawn(el, { compact, mouse: !compact }, async ({ root, copy }) => {
    const b = flat(copy());
    assert.deepEqual([b.width, b.height, b.borderRadius], [frame, frame, 6]);
    assert.deepEqual([glyph(copy()).size, glyph(copy()).color], [size, colors.foregroundMuted]);
    const at = corner(copy());
    assert.deepEqual([at?.top, at?.right], [inset, inset], "the glyph is 12 px from both edges");
    assert.equal(root.findAll(n => host(n) && /^(Copy|Copy code|ts)$/.test(String(n.props.children))).length, 0, "no word");
    assert.equal(root.findAll(n => host(n) && !!flat(n)?.borderBottomWidth).length, 0, "no bar");
  });
});

test("with a path, the path line stays and holds the same icon", async () => {
  for (const compact of [false, true]) await drawn(card({ ref: "src/menu.ts:3-4", lang: "ts" }), { compact, mouse: !compact }, async ({ root, copy }) => {
    assert.equal(root.findAll(n => host(n) && n.props.children === "src/menu.ts:3-4").length, 1);
    assert.equal(root.findAll(n => host(n) && n.props.children === "Copy code").length, 0, "no word");
    assert.deepEqual([flat(copy()).width, glyph(copy()).size], compact ? [44, 20] : [20, 14]);
    assert.equal(corner(copy()), null, "in the line, not over the code");
  });
});

test("it shows on hover and on keyboard focus, and always without a mouse", async () => {
  const seen = (n: TestNode) => { const s = flat(n); return s.opacity !== 0 && s.pointerEvents !== "none"; };
  for (const el of [WAYS["a card's code"], card({ ref: "src/menu.ts:3" }), fence]) {
    await drawn(el, { compact: false, mouse: true }, async ({ copy, box }) => {
      assert.equal(seen(copy()), false, "at rest");
      assert.equal(copy().props.accessibilityLabel, "Copy code", "a screen reader still gets it");
      assert.notEqual(copy().props.accessibilityElementsHidden, true);
      await act(async () => box().props.onMouseEnter()); assert.equal(seen(copy()), true, "hover");
      await act(async () => box().props.onMouseLeave()); assert.equal(seen(copy()), false);
      await act(async () => box().props.onFocus()); assert.equal(seen(copy()), true, "focus");
      await act(async () => box().props.onBlur({})); assert.equal(seen(copy()), false);
    });
    for (const compact of [false, true]) await drawn(el, { compact, mouse: false }, async ({ copy }) => assert.equal(seen(copy()), true, "touch"));
    await drawn(el, { compact: true, mouse: true }, async ({ copy }) => assert.equal(seen(copy()), true, "a phone's layout"));
  }
});

test("pressed, the icon turns into a check and says Copied", async () => {
  await drawn(WAYS["a card's code"], { compact: false, mouse: true }, async ({ copy }) => {
    assert.equal(glyph(copy()).name, "Copy");
    await act(async () => { await copy().props.onPress(); });
    assert.deepEqual([glyph(copy()).name, copy().props.accessibilityLabel], ["Check", "Copied"]);
  });
});

test("the code keeps clear of the icon", async () => {
  for (const [compact, room] of [[false, { paddingRight: 32 }], [true, { paddingTop: 44 }]] as const) await drawn(fence, { compact, mouse: !compact }, async ({ box }) => {
    for (const [k, v] of Object.entries(room)) assert.equal(flat(box())[k], v);
  });
});

test("a text to send keeps its worded Copy text button", async () => {
  await drawn(compact => createElement(CopyText, { text: "Hi Dana", theme, compact }), { compact: false, mouse: true }, async ({ root }) => {
    assert.equal(root.findAll(n => host(n) && n.props.accessibilityLabel === "Copy text" && typeof n.props.onPress === "function").length, 1);
    assert.ok(root.findAll(n => host(n) && n.props.children === "Copy text").length, "its words");
  });
});

/** The class: code gets its Copy from CopyBlock alone, so no place can draw a look of its own again. */
test("every Copy on code is CopyBlock's", async () => {
  const dir = join(import.meta.dirname, "..", "client");
  const own: string[] = [];
  let blocks = 0;
  for (const f of (await readdir(dir)).filter(f => f.endsWith(".tsx"))) {
    const src = await readFile(join(dir, f), "utf8");
    blocks += src.match(/<CopyBlock\b/g)?.length ?? 0;
    if (f !== "copy-text.tsx" && /<CopyButton\b|cards\.iconLabel\.copyCode/.test(src)) own.push(f);
  }
  assert.deepEqual(own, []);
  assert.ok(blocks >= 8, `${blocks} blocks`);
});
