// Screenshot scenes find a PR row by its accessible name. 2026-12-09 the row gained "#" ("Pull request #142: …", next to
// GitLab's "Merge request !41: …", bcc24ca5c) and ten scenes that spelled /^Pull request 142: / timed out (#926 scan,
// class 2). Scenes match rows only through scripts/ui-home.mjs prRowName, which this test holds to the app's own text.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { prRowName } from "../scripts/ui-home.mjs";
import { changeNoun, refOf } from "../shared/forge";

const rowName = (repo: string, n: number) => `${changeNoun([repo]).One} ${refOf(repo, n)}: Charge retry. Open details`;

test("prRowName matches the row name client/stacks.tsx draws, GitHub and GitLab", () => {
  assert.match(rowName("example/app", 142), prRowName(142));
  assert.doesNotMatch(rowName("example/app", 1420), prRowName(142));
  const gitlab = ["example/app", "gitlab.com/example/app", "gitlab:example/app"].find(r => refOf(r, 41).startsWith("!"));
  if (gitlab) assert.match(rowName(gitlab, 41), prRowName(41, { gitlab: true }));
  assert.match(readFileSync("client/stacks.tsx", "utf8"), /accessibilityLabel=\{`\$\{changeNoun\(\[pr\.repo\]\)\.One\} \$\{refOf\(pr\.repo, pr\.number\)\}: /,
    "client/stacks.tsx changed how a PR row is named: update prRowName in scripts/ui-home.mjs with it");
});

test("no screenshot script spells its own PR row regex", () => {
  const files = ["scripts/screenshots.mjs", "scripts/check-github-mode.mjs",
    ...readdirSync("scripts/shots").filter(f => f.endsWith(".mjs")).map(f => `scripts/shots/${f}`)];
  const own = /(?:\/\^|RegExp\(['"`]\^)(?:Pull|Merge) request /;
  const hits = files.flatMap(f => readFileSync(f, "utf8").split("\n").map((l, i) => own.test(l) ? `${f}:${i + 1}` : null).filter(Boolean));
  assert.deepEqual(hits, [], "match PR rows with prRowName(n) from scripts/ui-home.mjs");
});
