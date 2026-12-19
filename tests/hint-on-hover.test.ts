/**
 * Invariant 1009, its hint half: a control with a hint shows that hint on hover (desktop) and on a long-press (phone),
 * against the control. 2026-12-17, the developer on the pill popover's "Don't flag finishes": "What does this mean?
 * Explain on hover"; then "also this" on "Read & mute this turn", which had no hint at all.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import { hintTitleText } from "../shared/hover-title";

register("./support/native/hooks.mjs", import.meta.url);
const root = new URL("../", import.meta.url);
const read = (f: string) => readFileSync(new URL(f, root), "utf8");

test("the hover text is the hint, after the label of an icon-only control", () => {
  assert.equal(hintTitleText(undefined, "Stops the kettle timer"), "Stops the kettle timer");
  assert.equal(hintTitleText("Close.", "Setup stays where you left it"), "Close. Setup stays where you left it");
  assert.equal(hintTitleText("Pause", "  "), null);
  assert.equal(hintTitleText(undefined, undefined), null);
});

test("Follow-up's Pressable and Text show their hint: both pass their props through withHint", () => {
  const src = read("client/text.tsx");
  for (const name of ["Pressable", "Text"]) {
    const body = src.slice(src.indexOf(`export const ${name} = forwardRef`));
    assert.match(body.slice(0, body.indexOf("\n});")), /withHint\(/, `${name} must route accessibilityHint to hover and long-press`);
  }
});

test("a hint becomes the long-press label; a control's own long-press is kept", async () => {
  const { withHint } = await import("../client/text");
  const [plain] = withHint({ accessibilityHint: "Clears the lantern queue" } as { accessibilityHint: string; onLongPress?: unknown }, null);
  assert.equal(typeof plain.onLongPress, "function");
  const own = () => {};
  const [kept] = withHint({ accessibilityHint: "Clears the lantern queue", onLongPress: own }, null);
  assert.equal(kept.onLongPress, own);
  const [none] = withHint({} as { onLongPress?: unknown }, null);
  assert.ok(!("onLongPress" in none));
  const [quiet] = withHint({ accessibilityHint: "Hover to preview", hintTitle: false }, null);
  assert.ok(!("onLongPress" in quiet) && !("hintTitle" in quiet));
});

test("every footer link says what it does: FooterLink needs a hint, and each one passes it", () => {
  const files = readdirSync(new URL("client/", root)).filter(f => f.endsWith(".tsx")).map(f => `client/${f}`);
  let defined = 0;
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(/function FooterLink\([^)]*\{[^}]*\}\)/g)) { defined++; assert.match(m[0], /\bhint: string/, `${f}: FooterLink's hint is required`); }
    for (const m of src.matchAll(/<FooterLink\b[^>]*?\/>/gs)) assert.match(m[0], /\bhint=[{"]/, `${f}: ${m[0].slice(0, 120)}`);
  }
  assert.ok(defined >= 2, "the pill's and the setup dialog's FooterLink");
});

test("the pill's footer hints explain each link on its own, not repeat it", async () => {
  const { english } = await import("../shared/i18n");
  const pairs: [string, string][] = [["app.pill.readMute", "app.pill.readMuteHint"], ["app.pill.muteFinishes", "app.pill.muteFinishesHint"],
    ["app.pill.unmuteFinishes", "app.pill.unmuteFinishesHint"], ["app.pill.open", "app.pill.openHint"]];
  for (const [label, hint] of pairs) {
    const h = english(hint as never);
    assert.notEqual(h, hint, `${hint} exists`);
    assert.ok(h.split(/\s+/).length >= 6 && !h.includes(english(label as never)), `${hint}: ${h}`);
  }
});
