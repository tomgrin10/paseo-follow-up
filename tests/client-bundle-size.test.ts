// The client Paseo compiles from the shipped entry stays inside its byte budget, and its names are short (P2: the
// shipped entry is identifier-minified and reads each external once, scripts/build-client.mjs). Measured on what the
// phone actually evaluates: the shipped entry compiled the way Paseo compiles a plugin's client (compiler-build.js:
// a cjs bundle, then a whitespace and syntax minify with identifiers kept).
//
// A PR is judged on its own growth against its base, built on the same runner, and its merged tree against main's cap;
// main's cap is also judged on a push and at publish (scripts/client-size.mjs, invariant 1031,
// `a-pr-pays-only-for-its-own-bytes`).
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
// @ts-expect-error: a plain .mjs build script, no types
import { buildClientEntry, CLIENT_EXTERNALS, stripTranslatorNotes, textKeyIds, shortenTextKeys } from "../scripts/build-client.mjs";
import { paseoCompile, sizeOf, growthBase, baseSizeAt, assertNotMissingGenerated, addedReasons, judgeClientSize, parseReason, parseCap, capAt, GROWTH_ALLOWANCE, CAP_HEADROOM } from "../scripts/client-size.mjs";
import * as babel from "@babel/core";
import { english, englishText, flatKeys, textNotes, translator } from "../shared/i18n";
import { readFileSync, readdirSync } from "node:fs";
import { tempDir } from "./support/store-temp-dir";

/**
 * Main's cap on the compiled client, raw and gzip bytes: judged on a push to main or release/**, at publish, before
 * release-fu.sh tags, and on a PR's merged tree (a PR also answers for its growth, GROWTH_ALLOWANCE). When main reaches it, one PR raises it to main +
 * CAP_HEADROOM with the reason in its PR. History: 2026-12-16 2,276,214 / 700,141 (unminified 3,071,864 / 789,374).
 * 2026-12-17 (PR #900) raised for the lite list form, +8,651 / +2,894. 2026-12-18 (PR #1031) main 2,464,690 / 751,211,
 * set to main + CAP_HEADROOM. 2026-12-18 (translator notes stripped, PR #1027): measured there 2,461,256 / 750,132 before
 * and 2,309,677 / 721,605 after (-151,579 / -28,527); main after it 2,313,005 / 722,658. 2026-12-19: main d83a6e60 (after issue triage and other 12-18 merges) 2,378,427 /
 * 743,068, set to main + CAP_HEADROOM. 2026-12-21: main cae4b6d5 (after train w5: Telegram images and others) 2,390,226 /
 * 752,933, set to main + CAP_HEADROOM (PR #1113, the Slack section).
 * Traditional Chinese (Taiwan), packed: 2,654,546 / 812,540 including additional UI, within CAP_HEADROOM.
 */
export const CLIENT_BUDGET = { raw: 2_698_024, gzip: 822_998 };

const root = fileURLToPath(new URL("..", import.meta.url));
const shipped: string = await buildClientEntry();

test("the compiled client fits its budget: a PR its own growth and main's cap, main its cap", { timeout: 240_000 }, async () => {
  const head = sizeOf(await paseoCompile(shipped, root, CLIENT_EXTERNALS));
  const found = growthBase({ root });
  if (found?.error) assert.fail(`client size: ${found.error}`);
  const at = found?.base ? await baseSizeAt(root, found.base) : null;
  const base = at?.size ?? null;
  const verdict = judgeClientSize({ head, base, baseBroken: at?.broken ?? null, cap: CLIENT_BUDGET, baseCap: base ? capAt(root, found!.base!) : null, reasons: base ? addedReasons(root, found!.base!) : [] });
  console.log([found ? `Base: ${found.from}, ${found.base}.` : "No base (not a PR): main's cap.", ...verdict.lines].join("\n"));
  assert.ok(verdict.ok, verdict.lines.join("\n"));
});

test("two PRs that each fit their own growth and main's cap pass in either order", () => {
  // Invented sizes: main at 1,000,000 / 300,000, its cap main + CAP_HEADROOM; each PR adds 3,000 / 1,000, inside the
  // allowance. Each is judged against its own base on the merge ref, so the order they merge in never matters.
  const main = { raw: 1_000_000, gzip: 300_000 }, grow = (s: typeof main) => ({ raw: s.raw + 3_000, gzip: s.gzip + 1_000 });
  const cap = { raw: main.raw + CAP_HEADROOM.raw, gzip: main.gzip + CAP_HEADROOM.gzip };
  const first = grow(main), second = grow(first);
  assert.equal(judgeClientSize({ head: first, base: main, cap, baseCap: cap }).ok, true);
  assert.equal(judgeClientSize({ head: second, base: first, cap, baseCap: cap }).ok, true);
  // ... and main's own run judges the same cap.
  assert.equal(judgeClientSize({ head: second, cap }).ok, true);
  assert.match(judgeClientSize({ head: second, cap: main }).lines[0]!, /Raise CLIENT_BUDGET in one PR/);
});

test("growth past the allowance fails unless the PR adds its own reason file", () => {
  const base = { raw: 1_000_000, gzip: 300_000 };
  const head = { raw: base.raw + GROWTH_ALLOWANCE.raw + 5_000, gzip: base.gzip + 700 };
  const cap = { raw: 2_000_000, gzip: 600_000 };
  const bare = judgeClientSize({ head, base, cap });
  assert.equal(bare.ok, false);
  assert.match(bare.lines.join("\n"), /tests\/client-growth\/<this-change>\.md with "raw: 5000", "gzip: 0"/);
  const reason = { name: "tests/client-growth/acme-chart.md", ...parseReason("acme-chart.md", "raw: 5_000\ngzip: 0\n\nThe chart block draws its own axis labels, a new module.") };
  assert.equal(judgeClientSize({ head, base, cap, reasons: [reason] }).ok, true);
  assert.match(parseReason("x.md", "raw: 10\n").error!, /gzip/);
  assert.match(parseReason("x.md", "raw: 10\ngzip: 2\nbig").error!, /why/);
  assert.equal(judgeClientSize({ head, base, cap, reasons: [{ name: "x.md", ...parseReason("x.md", "raw: 1") }] }).ok, false);
});

test("a PR whose merged tree is over main's cap fails, though its growth fits (2026-12-20)", () => {
  // Invented sizes, the shape of wave 1's train: growth inside the allowance, main + the PR just past the gzip cap.
  // Before: a PR saw the cap as a note, passed, and main went over it; the next publish failed and burned its tag.
  const cap = { raw: 2_000_000, gzip: 600_000 };
  const base = { raw: 1_990_000, gzip: 599_500 }, head = { raw: 1_992_000, gzip: 600_400 };
  const v = judgeClientSize({ head, base, cap, baseCap: cap });
  assert.equal(v.ok, false, "a merged tree over main's cap fails the PR");
  assert.match(v.lines.join("\n"), /over main's cap \(2000000 \/ 600000\): over \(gzip\)/);
  assert.match(v.lines.join("\n"), /Trim the change, or raise CLIENT_BUDGET .* in one PR to main \+ CAP_HEADROOM/);
  // Main already over its cap: trimming alone can't pass, and the message says what can.
  const late = judgeClientSize({ head: { raw: 1_990_100, gzip: 600_600 }, base: { raw: 1_990_000, gzip: 600_500 }, cap, baseCap: cap });
  assert.equal(late.ok, false);
  assert.match(late.lines.join("\n"), /Main itself .* is already over its cap, so trimming this PR alone won't pass: a PR that brings main back under it lands first, or one PR raises CLIENT_BUDGET/);
  // Under the cap, growth alone decides, as before.
  assert.equal(judgeClientSize({ head: { raw: 1_991_000, gzip: 599_900 }, base, cap, baseCap: cap }).ok, true);
});

test("a PR that raises CLIENT_BUDGET is judged against its own cap, at most main + CAP_HEADROOM", () => {
  const oldCap = { raw: 2_000_000, gzip: 600_000 };
  const base = { raw: 2_000_000, gzip: 600_500 }, head = { raw: 2_000_100, gzip: 600_520 };
  // The base carries main's cap; the merged tree carries the PR's new one.
  const raised = { raw: base.raw + CAP_HEADROOM.raw, gzip: base.gzip + CAP_HEADROOM.gzip };
  const ok = judgeClientSize({ head, base, cap: raised, baseCap: oldCap });
  assert.equal(ok.ok, true, ok.lines.join("\n"));
  assert.match(ok.lines.join("\n"), /raises CLIENT_BUDGET from 2000000 \/ 600000/);
  // Past main + CAP_HEADROOM: refused.
  const tooHigh = judgeClientSize({ head, base, cap: { raw: raised.raw + 1_000, gzip: raised.gzip + 1_000 }, baseCap: oldCap });
  assert.equal(tooHigh.ok, false);
  assert.match(tooHigh.lines.join("\n"), /more than main \+ CAP_HEADROOM/);
  // Raised, but still under the merged tree: fails against its own new cap.
  const short = judgeClientSize({ head, base, cap: { raw: 2_000_050, gzip: 600_510 }, baseCap: oldCap });
  assert.equal(short.ok, false);
  assert.match(short.lines.join("\n"), /over this PR's new cap/);
});

test("a PR that raises only one dimension of CLIENT_BUDGET is held to the headroom on that one alone", () => {
  // Invented sizes. Main's raw is a byte more than CAP_HEADROOM under the unchanged raw cap; the PR raises gzip only.
  // Before: the unchanged raw cap was judged as a raise too and failed "over (raw)".
  const oldCap = { raw: 2_000_000, gzip: 600_000 };
  const base = { raw: oldCap.raw - CAP_HEADROOM.raw - 1, gzip: 600_500 }, head = { raw: base.raw, gzip: 600_520 };
  const v = judgeClientSize({ head, base, cap: { raw: oldCap.raw, gzip: base.gzip + CAP_HEADROOM.gzip }, baseCap: oldCap });
  assert.equal(v.ok, true, v.lines.join("\n"));
  // The raised dimension still answers to the headroom.
  const high = judgeClientSize({ head, base, cap: { raw: oldCap.raw, gzip: base.gzip + CAP_HEADROOM.gzip + 1_000 }, baseCap: oldCap });
  assert.equal(high.ok, false);
  assert.match(high.lines.join("\n"), /more than main \+ CAP_HEADROOM .*: over \(gzip\)/);
});

test("check:client-cap exits 2, not 1, when the cap file can't be read", async t => {
  const { spawnSync } = await import("node:child_process");
  const { cp } = await import("node:fs/promises");
  const dir = await tempDir(t, "follow-up-cap-cli-");
  await mkdir(join(dir, "scripts"), { recursive: true });
  for (const f of ["check-client-cap.mjs", "client-size.mjs", "generated-files.mjs"]) await cp(join(root, "scripts", f), join(dir, "scripts", f));
  const run = spawnSync(process.execPath, [join(dir, "scripts", "check-client-cap.mjs")], { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /client cap: can't read tests\/client-bundle-size\.test\.ts/);
});

test("main's cap is read from the base commit: the cap file parses, and a PR sees whether it changed CLIENT_BUDGET", () => {
  assert.deepEqual(parseCap(readFileSync(fileURLToPath(import.meta.url), "utf8")), CLIENT_BUDGET);
  assert.deepEqual(parseCap("export const CLIENT_BUDGET = { raw: 1_234, gzip: 56 };"), { raw: 1234, gzip: 56 });
  assert.equal(parseCap("no cap here"), null);
  assert.ok(capAt(root, "HEAD"), "this commit's cap reads back");
  assert.equal(capAt(root, "0".repeat(40)), null, "a commit without the file has no cap to compare");
});

test("main's cap keeps the headroom it was set with: no PR leaves it under main + CAP_HEADROOM's floor", () => {
  // The cap is never set to zero headroom (2026-12-17: lowering it to ~2 KB over main made the next PR's 1 KB fail).
  assert.ok(CAP_HEADROOM.raw >= 8 * GROWTH_ALLOWANCE.raw && CAP_HEADROOM.gzip >= 8 * GROWTH_ALLOWANCE.gzip);
});

test("the base is the merge ref's first parent on a PR, none on a push", () => {
  assert.equal(growthBase({ root, env: { GITHUB_EVENT_NAME: "push" } }), null);
  assert.equal(growthBase({ root, env: {} }), null);
});

test("the shipped entry reads each external once, into one namespace, and imports nothing by name", () => {
  const imports = [...shipped.matchAll(/^import\s+(.*?)\s+from\s+"([^"]+)";$/gm)];
  assert.ok(imports.length > 0, "the entry still imports the host's modules");
  for (const [line, what] of imports) assert.match(what!, /^\* as [\w$]+$/, `a named import survives (Paseo's compile would spell its module name at every use): ${line}`);
  const from = imports.map(m => m[2]);
  assert.equal(new Set(from).size, from.length, "one import per external");
});

test("the shipped entry's own names are minified", () => {
  // A long internal name in the bundle means minifyIdentifiers was dropped. Exported names, the host's (`_e2.useMemo`)
  // and object keys stay; a top-level function of ours never does.
  assert.doesNotMatch(shipped, /\bfunction (buildHome|createPaseoWorkspaces|reportDrop)\b/);
});

/** The client as the phone evaluates it, for the translator-note tests (invariant 1027). */
const compiled: string = await paseoCompile(shipped, root, CLIENT_EXTERNALS);
/** The compiled client with its string escapes read back, so text is compared as the phone sees it. */
const unescaped = compiled.replace(/\\u\{([0-9a-f]+)\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|\\(.)/gi, (_, cp, u, x, ch) =>
  cp || u || x ? String.fromCodePoint(parseInt(cp || u || x, 16)) : ({ n: "\n", t: "\t", r: "\r" } as Record<string, string>)[ch] ?? ch);

test("translator notes never ship: no note reaches the compiled client, every English string does (invariant 1027)", () => {
  const notes = Object.entries(textNotes());
  assert.ok(notes.length > 1000, "the tables still carry their notes in source, for npm run i18n:export");
  const shipped = notes.filter(([, note]) => unescaped.includes(note)).map(([key]) => key);
  assert.deepEqual(shipped, [], "notes in the compiled client: strip them in scripts/build-client.mjs (stripTranslatorNotes)");
  const leaves = (o: object): string[] => Object.values(o).flatMap(v => typeof v === "string" ? [v] : leaves(v));
  const missing = leaves(englishText()).filter(text => !unescaped.includes(text));
  assert.deepEqual(missing, [], "English the client lost with its notes");
});

test("stripping a table's notes leaves its English unchanged and only cuts notes", { timeout: 60_000 }, async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const out = await build({ entryPoints: [`${root}shared/i18n.ts`], bundle: true, format: "esm", platform: "neutral", write: false,
    logLevel: "silent", external: CLIENT_EXTERNALS, plugins: [stripTranslatorNotes(babel)] });
  const stripped = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.text).toString("base64")}`) as typeof import("../shared/i18n");
  assert.deepEqual(stripped.englishText(), englishText());
  assert.ok(Object.values(stripped.textNotes()).every(note => note === undefined), "every note is gone");
});

test("a text leaf that isn't two plain strings fails the client build instead of shipping its note", async t => {
  const dir = await tempDir(t, "follow-up-text-");
  await mkdir(join(dir, "shared", "text"), { recursive: true });
  const area = join(dir, "shared", "text", "acme.ts");
  await writeFile(area, `import { texts } from "./define";\nconst lead = "Shown on the made-up Acme screen";\nexport default texts(() => ({ acme: { title: ["Acme", lead + " as its title."] } }));\n`);
  const bundle = () => build({ entryPoints: [area], bundle: true, format: "esm", write: false, logLevel: "silent", external: ["./define"], plugins: [stripTranslatorNotes(babel)] });
  await assert.rejects(bundle(), /two plain string literals/);
  await writeFile(area, `import { texts } from "./define";\nexport default texts(() => ({ acme: { title: ["Acme", \`Shown on the made-up Acme screen as its title.\`] } }));\n`);
  assert.doesNotMatch((await bundle()).outputFiles[0]!.text, /made-up Acme screen/, "a plain template note is cut too");
  // A leaf held in a variable is type-valid, but no property walk sees it as a leaf: the table walk fails it.
  await writeFile(area, `import { texts } from "./define";\nconst title = ["Acme", "Shown on the made-up Acme screen as its title."] as const;\nexport default texts(() => ({ acme: { title } }));\n`);
  await assert.rejects(bundle(), /written in place/);
  await writeFile(area, `import { texts } from "./define";\nconst more = { title: ["Acme", "Shown on the made-up Acme screen as its title."] } as const;\nexport default texts(() => ({ acme: { ...more } }));\n`);
  await assert.rejects(bundle(), /plain `key: value` entries/);
  await writeFile(area, `export const acme = { title: ["Acme", "Shown on the made-up Acme screen as its title."] };\n`);
  await assert.rejects(bundle(), /exports default texts/);
});

/** Every leaf key, and each plural key's base (`x.count` for `x.count_one`), as source spells them. */
const PLURAL = /_(zero|one|two|few|many|other)$/;
const leafKeys = flatKeys(englishText());
const pluralBases = [...new Set(leafKeys.filter(k => PLURAL.test(k)).map(k => k.replace(PLURAL, "")))];

test("no full text key reaches the compiled client: call sites and tables carry short ids (invariant 1092)", () => {
  assert.ok(leafKeys.length === Object.keys(textNotes()).length && pluralBases.length > 10, "the source still has its full keys");
  const left = [...leafKeys, ...pluralBases].filter(key => [`"${key}"`, `'${key}'`, `\`${key}\``].some(q => compiled.includes(q)));
  assert.deepEqual(left, [], "full keys in the compiled client: scripts/build-client.mjs (shortenTextKeys) missed them");
});

test("the packed Taiwan Chinese resource agrees with every source lookup", { timeout: 120_000 }, async () => {
  const keys = [...leafKeys, ...pluralBases];
  const vars = { count: 2, time: "09:00" };
  const contents = 'import { translator } from "./shared/i18n"; const t = translator("zh-TW"); export const read = (v) => [' +
    keys.map(key => 't(' + JSON.stringify(key) + ', v)').join(",") + '];';
  const text: string = await buildClientEntry({ stdin: { contents, resolveDir: root, loader: "ts" } });
  const mod = await import("data:text/javascript;base64," + Buffer.from(text).toString("base64"));
  const t = translator("zh-TW");
  assert.deepEqual(mod.read(vars), keys.map(key => t(key as never, vars)));
});

test("every key, plural forms too, reads the same English through the packed client's short ids (invariant 1092)", { timeout: 120_000 }, async () => {
  // One generated module that reads every key the way client code does (a literal at the call site), built by the
  // same pipeline as the shipped entry, so the table rewrite and the call-site rewrite must agree on every id.
  const calls = [...leafKeys.map(k => `english(${JSON.stringify(k)})`),
    ...pluralBases.flatMap(k => [1, 2].map(n => `english(${JSON.stringify(k)}, { count: ${n} })`))];
  const contents = `import { english, englishText } from "./shared/i18n";\nexport const read = () => [${calls.join(",\n")}];\nexport const table = () => englishText();\n`;
  const text: string = await buildClientEntry({ stdin: { contents, resolveDir: root, loader: "ts" } });
  assert.doesNotMatch(text, /"(home|settings|needsYou)\.[\w.]+"/, "the generated module's literals were shortened");
  const mod = await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`) as { read: () => string[]; table: () => Record<string, unknown> };
  const want = [...leafKeys.map(k => english(k as never)), ...pluralBases.flatMap(k => [1, 2].map(n => english(k as never, { count: n })))];
  assert.deepEqual(mod.read(), want);
  assert.ok(Object.keys(mod.table()).every(id => /^[A-Za-z][A-Za-z0-9]*(_[a-z]+)?$/.test(id)), "the packed table is flat, keyed by short ids");
});

test("a key built at run time resolves from the keys it can be, and one the build can't see fails it (invariant 1092)", async t => {
  const dir = await tempDir(t, "follow-up-keys-");
  await mkdir(join(dir, "shared", "text"), { recursive: true });
  await writeFile(join(dir, "shared", "text", "acme.ts"), `import { texts } from "./define";\nexport default texts(() => ({ acme: {
    title: ["Acme", "note"], tone: { calm: ["Calm", "note"], loud: ["Loud", "note"] },
    grid: { north: { left: ["North left", "note"] }, south: { right: ["South right", "note"] } },
    widgets_one: ["{{count}} widget", "note"], widgets_other: ["{{count}} widgets", "note"] } }));\n`);
  const ids: Map<string, string> = await textKeyIds(babel, join(dir, "shared", "text"));
  assert.deepEqual([...ids.keys()].sort(), ["acme.grid.north.left", "acme.grid.south.right", "acme.title", "acme.tone.calm", "acme.tone.loud", "acme.widgets", "acme.widgets_one", "acme.widgets_other"]);
  assert.equal(ids.get("acme.widgets_one"), `${ids.get("acme.widgets")}_one`, "a plural form is its base's id plus the suffix");
  const shorten = async (code: string) => (await babel.transformAsync(code, { babelrc: false, configFile: false, sourceType: "module", parserOpts: { allowReturnOutsideFunction: true }, plugins: [shortenTextKeys(ids)] }))!.code!;
  const run = async (code: string) => new Function(await shorten(code))() as unknown;
  assert.equal(await run(`return "acme.title";`), ids.get("acme.title"));
  assert.deepEqual(await run(`const of = d => \`acme.tone.\${d}\`; return [of("calm"), of("loud"), of("quiet"), of("constructor")];`),
    [ids.get("acme.tone.calm"), ids.get("acme.tone.loud"), "", ""], "a template resolves to the id of the key it spells, or to no key");
  assert.deepEqual(await run(`const of = (a, b) => \`acme.grid.\${a}.\${b}\`; return [of("north", "left"), of("south", "right"), of("north", "right")];`),
    [ids.get("acme.grid.north.left"), ids.get("acme.grid.south.right"), ""]);
  assert.equal(await run(`const n = "widgets"; return \`acme.\${n}\`;`), ids.get("acme.widgets"), "a plural base resolves");
  await assert.rejects(shorten(`const d = "calm"; export const k = "acme.tone." + d;`), /built from parts/);
  await assert.rejects(shorten(`const d = "calm"; export const k = \`acme.tones.\${d}\`;`), /no text key/);
  assert.match(await shorten(`export const file = "acme.json", other = \`follow-up.\${1}\`;`), /"acme\.json"/, "strings that aren't keys stay");
});

test("client code reads text by key, never through englishText()'s nesting, which the packed client flattens (invariant 1092)", () => {
  const files = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);
  const nested = [...files("client"), ...files("shared"), "index.client.tsx"].filter(f => f !== join("shared", "i18n.ts"))
    .filter(f => /englishText\(\)\s*(\?\.|\.|\[)/.test(readFileSync(join(root, f), "utf8").replace(/\/\/.*$/gm, "")));
  assert.deepEqual(nested, []);
});

test("a base that doesn't build: the head is judged by the absolute cap alone, and a head failure still fails", () => {
  // Invented sizes. The base is main with a build the PR repairs, so there is no size to grow from.
  const cap = { raw: 1_000_000, gzip: 300_000 };
  const under = judgeClientSize({ head: { raw: 900_000, gzip: 280_000 }, base: null, baseBroken: "Build failed with 1 error", cap });
  assert.equal(under.ok, true);
  assert.match(under.lines[0]!, /base does not build; judged by the absolute cap/);
  const over = judgeClientSize({ head: { raw: 1_000_001, gzip: 280_000 }, base: null, baseBroken: "Build failed with 1 error", cap });
  assert.equal(over.ok, false, "a broken base never hides a head over the cap");
  assert.match(over.lines.join("\n"), /base does not build/);
  // A base that builds keeps the growth rule: the same head, 10 KB over its base, fails the allowance though under the cap.
  const grew = judgeClientSize({ head: { raw: 900_000, gzip: 280_000 }, base: { raw: 890_000, gzip: 279_000 }, cap });
  assert.equal(grew.ok, false);
  assert.match(grew.lines[0]!, /grows the compiled client/);
});

test("baseSizeAt catches only the base's build: a commit git can't find still throws", async () => {
  await assert.rejects(baseSizeAt(root, "0".repeat(40)), "an unknown base commit fails the check instead of dropping it to the cap");
});

test("a base tree builds: its generated files are written there first, so growth is judged against a real size", { timeout: 300_000 }, async () => {
  // invariant 1073 keeps generated files out of git, so `git archive` of any base lacks them. 2026-12-19: every PR's
  // base read "does not build" (could not resolve ../shared/list-fingerprint) and growth silently fell back to the cap.
  const at = await baseSizeAt(root, "HEAD");
  assert.equal(at.broken, undefined, `this commit's own tree must build as a base: ${at.broken}`);
  assert.ok(at.size && at.size.raw > 0);
});

test("a base 'broken' only by a missing generated file fails loudly instead of falling back to the cap", () => {
  assert.throws(() => assertNotMissingGenerated('Could not resolve "../shared/list-fingerprint"'), /missing the generated shared\/list-fingerprint\.ts/);
  assert.doesNotThrow(() => assertNotMissingGenerated("Expected \";\" but found \"}\""), "a real client build error stays invariant 1068's cap judgment");
});

test("npm run check:client-cap judges this tree's client against its own CLIENT_BUDGET, as main's run does", { timeout: 240_000 }, async () => {
  // The release script runs it on the commit it will tag, before it tags (invariant 1031): its exit is main's verdict.
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync(process.execPath, [join(root, "scripts", "check-client-cap.mjs")], { cwd: root, encoding: "utf8" });
  const verdict = judgeClientSize({ head: sizeOf(await paseoCompile(shipped, root, CLIENT_EXTERNALS)), cap: CLIENT_BUDGET });
  assert.equal(run.stdout.trim(), verdict.lines.join("\n"), run.stderr);
  assert.equal(run.status, verdict.ok ? 0 : 1);
});
