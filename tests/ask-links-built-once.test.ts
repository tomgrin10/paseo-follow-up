import test from "node:test";
import assert from "node:assert/strict";
import { questionSchema } from "../shared/questions";
import { askPrs, askPrsFor } from "../shared/presentation";
import { INVARIANTS } from "../shared/status-invariants";
import type { Workspace } from "../shared/model";
import { clock, pr, workspace } from "./fixtures";

// what-an-ask-names-is-built-once (2026-12-23): the worker's self-check one-question-block built what an ask can name, the
// workspace's whole PR list, twice for every question on every pass, and the idle worker's self-checks cost twice the CPU.
const check = INVARIANTS.find(i => i.id === "one-question-block")!.check as (w: Workspace, now: number) => string | null;
type Link = { url?: string; label?: string };
const question = (n: number, links: Link[], words = `Merge #${n}?`) =>
  ({ ...questionSchema.parse({ id: `Q${n}`, title: `Question ${n}`, question: words, askedBy: "main-agent", askedAt: new Date(clock).toISOString(), mode: "work-around" }), links }) as Workspace["questions"][number];
const link = (n: number): Link => ({ url: `https://github.com/example/other/pull/${n}`, label: `#${n}` });

/** How often a check reads the workspace's PRs: every build of the list reads each PR's repository and number. */
function reads(questions: Workspace["questions"], prs = 30): number {
  let n = 0;
  const list = Array.from({ length: prs }, (_, i) => new Proxy({ ...pr(), key: `example/app#${i + 1}`, number: i + 1 }, { get(t, k, r) { if (k === "number") n++; return Reflect.get(t, k, r); } }));
  assert.equal(check({ ...workspace(), prs: list, questions }, clock), null);
  return n;
}
test("the PR list is built once for a workspace, however many questions it has, and not at all when none has a link", () => {
  const one = reads([question(1, [link(1)])]);
  assert.ok(one > 0, "a question with a link needs it");
  assert.equal(reads(Array.from({ length: 60 }, (_, i) => question(i + 1, [link(i + 1)]))), one, "60 questions read the PRs as often as one");
  assert.equal(reads(Array.from({ length: 60 }, (_, i) => question(i + 1, []))), 0, "no links, nothing to check");
});

test("one question's links never reach the next one's", () => {
  const prs = [pr()]; const names = askPrsFor(prs);
  const first = names([link(7)]), second = names([link(8)]), none = names([]);
  const urls = (k: ReturnType<typeof askPrs>) => k.changes!.map(c => c.url);
  assert.deepEqual(urls(none), urls(askPrs(prs, []))); assert.equal(none.changes!.length, 1);
  assert.deepEqual([urls(first), urls(second)], [urls(askPrs(prs, [link(7)])), urls(askPrs(prs, [link(8)]))]);
  assert.ok(!urls(second).includes(link(7).url!)); assert.notEqual(first, second); assert.notEqual(first.changes, none.changes);
  // A link to a PR the workspace tracks adds nothing, in any case; the same link twice counts once.
  assert.equal(names([{ url: prs[0]!.key.replace(/^(.*)#(\d+)$/, "https://github.com/$1/pull/$2").toUpperCase().replace("HTTPS://GITHUB.COM", "https://github.com").replace("/PULL/", "/pull/") }]).changes!.length, 1);
  assert.equal(names([link(7), link(7)]).changes!.length, 2);
});

test("the check still finds each break, also behind sixty good questions", () => {
  const page = "https://example.com/acme/plan", good = Array.from({ length: 60 }, (_, i) => question(i + 100, [link(i + 100)]));
  const broken: [Link[], string, string][] = [
    [[{ url: " ", label: "Plan" }], "Read the plan?", "Q1:   is in its text and repeated below"],
    [[{ url: `${page} `, label: "Plan" }], `Read ${page}?`, "Q1: a link its text doesn't name is gone"],
    [[{ url: `Read ${page}` }, { url: page, label: "Plan" }], `Read ${page}?`, `Q1: Read ${page} left its text`],
  ];
  for (const [links, words, says] of broken) assert.equal(check({ ...workspace(), prs: [pr()], questions: [...good, question(1, links, words)] }, clock), says);
});
