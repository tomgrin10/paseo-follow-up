// a-new-files-tint-runs-to-the-edge (docs/prs.md, All files): in one column the tint behind a new or deleted file's lines
// runs to the card's edge like in the files around it; beside files in two sides it ends at its longest line. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme, type Rendered } from "./support/render";

const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const { FilesAll, patchAllKey } = await import("../client/pr-files-all");

const KEY = "example/app#41", AT = { headSha: "sha1", base: "main" };
const PATCHES: Record<string, string> = {
  "new.ts": "@@ -0,0 +1,2 @@\n+const LIMIT = 40;\n+export const cap = (n: number) => Math.min(n, LIMIT);",
  "old.ts": "@@ -1,1 +0,0 @@\n-done();",
  "both.ts": "@@ -1,1 +1,1 @@\n-return 40;\n+return limit;",
};
const FILES = [["new.ts", "added"], ["old.ts", "removed"], ["both.ts", "modified"]].map(([path, change]) => ({ path, change, additions: 1, deletions: 1 }));

test("a-new-files-tint-runs-to-the-edge: in one column, and again when two sides are left; beside two sides it ends at its longest line", async t => {
  rpc.reply = (_, input) => ({ path: input?.path, patch: PATCHES[input?.path] });
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  for (const [path, patch] of Object.entries(PATCHES)) client.setQueryData(patchAllKey({ key: KEY, ...AT }, path), { path, head: AT.headSha, patch });
  const page = (width: number, layout: "one" | "split") => createElement(QueryClientProvider, { client }, createElement(FilesAll as never, { ctx: { theme, compact: false, now: 0, openLink() {} }, s: { key: KEY, repo: "example/app", url: "", ...AT }, files: FILES, tree: [], filter: null, layout, width, closed: new Set(), onFolder() {}, threads: [], thread: () => null, writing: null }));
  let r!: Rendered; const draw = (width: number, layout: "one" | "split") => act(async () => { if (r) r.update(page(width, layout)); else r = create(page(width, layout)); });
  t.after(() => act(() => r.unmount()));
  /** How far each file's tint runs: 0 is to the edge. */
  const tints = () => Object.fromEntries(r.root.findAll(n => !!n.props.d?.lines).map(n => [n.props.d.path as string, n.props.d.tint as number]));
  await draw(700, "split"); assert.deepEqual(tints(), { "new.ts": 0, "old.ts": 0, "both.ts": 0 }, "too narrow for two sides");
  await draw(2000, "split"); const wide = tints();
  assert.equal(wide["both.ts"], 0); assert.ok(wide["new.ts"]! > 0 && wide["new.ts"]! < 2000); assert.equal(wide["old.ts"], wide["new.ts"], "short ones end together, half way");
  await draw(2000, "one"); assert.deepEqual(tints(), { "new.ts": 0, "old.ts": 0, "both.ts": 0 }, "one column picked at the same width");
  await draw(2000, "split"); assert.deepEqual(tints(), wide);
});
