import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Invariant 1241, a-source-install-builds. Installed from a folder, Follow-up is compiled by Paseo from its source, and
 * Paseo refuses any module outside client/, server/ and shared/ (its plugins/compiler-build.js, `directoryTarget`), a
 * type-only import and a JSON file included. The npm package hides a violation: it ships the client already bundled.
 */
const ts = createRequire(import.meta.url)("typescript-5") as typeof import("typescript-5");
const root = fileURLToPath(new URL("..", import.meta.url));
const ENTRIES = ["index.client.tsx", "index.server.ts"];
const ALLOWED = /^(client|server|shared)\//;

/** The file a relative import names, as Paseo's builder resolves it. */
function fileOf(from: string, specifier: string): string | null {
  const base = resolve(dirname(join(root, from)), specifier);
  const names = [base, ...[".ts", ".tsx", ".mts", ".mjs", ".cjs", ".js", ".d.mts", ".d.cts", ".d.ts", ".json"].map(x => base + x), join(base, "index.ts"), join(base, "index.tsx")];
  const file = names.find(n => existsSync(n) && statSync(n).isFile());
  return file ? relative(root, file) : null;
}
/** Every module `entry` reaches by a relative import, each with the file that imports it. */
function reached(entry: string) {
  const seen = new Map<string, string>([[entry, ""]]); const unresolved: string[] = [];
  for (const [file] of seen) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const { importedFiles, referencedFiles } = ts.preProcessFile(readFileSync(join(root, file), "utf8"), true, true);
    for (const { fileName } of [...importedFiles, ...referencedFiles.map(r => ({ fileName: r.fileName.startsWith(".") ? r.fileName : `./${r.fileName}` }))]) {
      if (!fileName.startsWith(".")) continue;
      const target = fileOf(file, fileName);
      if (!target) unresolved.push(`${file} imports ${fileName}`); else if (!seen.has(target)) seen.set(target, file);
    }
  }
  return { modules: seen, unresolved };
}

for (const entry of ENTRIES) test(`every module ${entry} reaches is in client/, server/ or shared/, so a folder install builds`, () => {
  const { modules, unresolved } = reached(entry);
  assert.ok(modules.size > 100, `walked ${modules.size} modules`);
  assert.deepEqual(unresolved, [], "every relative import was followed");
  const outside = [...modules].filter(([file]) => file !== entry && !ALLOWED.test(file)).map(([file, by]) => `${by} imports ${file}`);
  assert.deepEqual(outside, [], "Paseo refuses these when Follow-up is installed from a folder: move the module into shared/, or have scripts/build.mjs write what it needs there");
});

test("the client's own version is package.json's", async () => {
  const { OWN_VERSION } = await import("../shared/own-version");
  assert.equal(OWN_VERSION, JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version);
});
