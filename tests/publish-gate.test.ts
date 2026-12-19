import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { npmSpecs, readPins } from "../scripts/pins.mjs";

// Invariant publish-gate-checks-run-on-every-pr. 2026-11-11: the publish workflow ran `npm run test:install`, PR CI
// didn't, so #116 merged green and v2.0.0-rc.3 failed at publish. Every check the publish job runs, and every CLI it
// installs for them, runs in PR CI too, in a job triggered by pull_request.
const steps = (yaml: string) => [...yaml.matchAll(/^\s*(?:-\s+)?run:\s*(.+)$/gm)].map(m => m[1].trim());
const checks = (yaml: string) => steps(yaml).filter(s => /^npm (run \S+|pack --dry-run|test)\b/.test(s)).map(s => s.split(/\s+#/)[0]);
// The CLIs come from scripts/pins.mjs (agent-pins-one-source): each `specs=$(node <…>pins.mjs --npm [package…])` resolves
// against scripts/agent-pins.json (a publish retry's tag or the workflow's own: both are this tree's file at its own
// revision), and a literal `npm install --global x@1` still counts. Before 2026-12-18 only literals were read, so once
// the pins moved into multiline steps both lists were empty and the comparison always passed (CodeRabbit on #1011).
const literalClis = (yaml: string) => steps(yaml).filter(s => /^npm install (-g|--global)\b/.test(s)).flatMap(s => s.split(/\s+/).filter(w => /^@?[\w./-]+@[\w.-]+$/.test(w) && !w.startsWith("npm@")));
const pinnedClis = (yaml: string) => [...yaml.matchAll(/^\s*specs=\$\(node \S*pins(?:\.mjs)?"? --npm((?: [@\w./-]+)*)\)\s*$/gm)].flatMap(m => npmSpecs(readPins(), m[1].trim() ? m[1].trim().split(/\s+/) : undefined));
const clis = (yaml: string) => [...new Set([...literalClis(yaml), ...pinnedClis(yaml)])];

test("publish-gate-checks-run-on-every-pr: PR CI runs every check and CLI the publish workflow gates on", async () => {
  const publish = await readFile(".github/workflows/publish-npm.yml", "utf8");
  const ci = await readFile(".github/workflows/ci.yml", "utf8");
  assert.match(ci, /^on:\s*\n(\s+.*\n)*?\s+pull_request:/m, "ci.yml runs on pull_request");
  assert.ok(checks(publish).includes("npm run test:install"), "the publish gate still runs test:install");
  assert.deepEqual(checks(publish).filter(c => !checks(ci).includes(c)), [], "publish checks missing from PR CI");
  assert.ok(clis(publish).length > 0, "the publish job's CLIs are read (a reader that finds none would pass any drift)");
  assert.deepEqual(clis(publish).filter(c => !clis(ci).includes(c)), [], "CLIs (and versions) the publish checks use but PR CI doesn't install");
  // The reader has teeth: a publish step that installs a package PR CI doesn't is caught.
  const extra = publish.replace('specs=$(node "$pins" --npm)', 'specs=$(node "$pins" --npm)\n          specs=$(node scripts/pins.mjs --npm newestPaseo)');
  assert.notEqual(extra, publish);
  assert.deepEqual(clis(extra).filter(c => !clis(ci).includes(c)), [`newestPaseo@${readPins().newestPaseo}`]);
});
