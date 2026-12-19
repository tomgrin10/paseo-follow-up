// A scene reads settled history from the whole record (invariant 1057, a-scene-reads-settled-history-whole).
// `follow.list` is lite (invariant 900, a-list-carries-live-work): it carries live work, and a batch leaves it once it
// settles (a blocked batch the engine moved on from, a cancelled or completed one). A scene that waits for a batch's
// settled fields (`movedOn`, `settledAt`) through `follow.list` finds no batch and times out, though the engine did its
// part. 2026-12-18: batch-churn timed out on "the blocked answer moved on" in every run after #900; state.json held
// `movedOn: changed` the whole time. Settled history is one read away: `follow.get` returns the whole workspace.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const files = ["scripts/screenshots.mjs", ...readdirSync("scripts/shots").filter(f => f.endsWith(".mjs")).map(f => `scripts/shots/${f}`)];
const SETTLED = /\.movedOn\b|\.settledAt\b/;

/** Each line that reads a batch's settled fields from `follow.list`, directly or through a helper defined on it. */
export function settledReadsFromList(src: string): number[] {
  const lines = src.split("\n");
  // Helpers whose body reads follow.list: `const ws = async () => (await call("follow.list", ...` (one line).
  const helpers = [...src.matchAll(/const (\w+) = async \([^)]*\) => [^\n]*"follow\.list"/g)].map(m => m[1]!);
  const viaHelper = helpers.length ? new RegExp(`\\b(${helpers.join("|")})\\(`) : null;
  const out: number[] = [];
  lines.forEach((line, i) => {
    if (!SETTLED.test(line) || /^\s*\/\//.test(line)) return;
    if (line.includes('"follow.list"') || viaHelper?.test(line)) out.push(i + 1);
  });
  return out;
}

test("screenshot scenes: no settled batch field is read from the lite list", () => {
  const found = files.flatMap(f => settledReadsFromList(readFileSync(f, "utf8")).map(n => `${f}:${n}`));
  assert.deepEqual(found, [], "follow.list drops a batch once it settles; read movedOn/settledAt through follow.get");
});

test("the check finds a direct read and a read through a list helper, and passes follow.get", () => {
  assert.deepEqual(settledReadsFromList(`const b = (await call("follow.list", {})).workspaces[0].batches[0].movedOn;`), [1]);
  assert.deepEqual(settledReadsFromList(`const ws = async () => (await call("follow.list", {})).workspaces.find(x => x.id === id);\nawait until("x", async () => (await ws())?.batches[0]?.movedOn?.why === "changed");`), [2]);
  assert.deepEqual(settledReadsFromList(`const ws = async () => (await call("follow.get", { workspaceId: id })).workspace;\nawait until("x", async () => (await ws())?.batches[0]?.movedOn?.why === "changed");`), []);
});
