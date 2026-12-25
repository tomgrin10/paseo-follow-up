// Settings → Pull requests' repository rows as they are drawn (docs/settings.md#pull-requests), with the worker's
// answers held back. Every name is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { emptyStatsSettings, statsRepoSettingsSchema, type SetPrStatsInput, type StatsSettingsView } from "../shared/pr-stats-settings";
import type { ReviewerEntry } from "../shared/reviewers";

const { PrStatsSettings } = await import("../client/pr-stats-settings");
const { ReviewerSettings } = await import("../client/reviewers");
const { openFold } = await import("../client/fold");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const REPO = "acme/web", PAUSED = "acme/docs";

async function drawn(Page: unknown) {
  let r!: Rendered;
  await act(() => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(Page, { theme, compact: false }))); });
  const settle = () => act(async () => { await new Promise(res => setImmediate(res)); });
  const shows = (words: string) => r.root.findAll(n => typeof n.type === "string" && [n.props.children].flat().join("") === words).length > 0;
  const seen = (what: string, check: () => boolean) => until(async () => { await settle(); return check(); }, what);
  const find = (prop: string, label: string) => r.root.findAll(n => typeof n.type !== "string" && typeof n.props[prop] === "function" && (n.props.accessibilityLabel ?? n.props.title) === label)[0];
  const press = (label: string) => act(async () => { find("onPress", label)!.props.onPress(); });
  return { settle, shows, seen, find, press, unmount: () => act(() => r.unmount()) };
}

const view = (state: "on" | "paused" | "off"): StatsSettingsView => {
  const settings = statsRepoSettingsSchema.parse({ enable_stats: state === "on" });
  return { settings: emptyStatsSettings(), timeZone: "UTC", hours: { days: [1, 2, 3, 4, 5], from: 540, to: 1080 }, weekStart: 1, estimate: null,
    repos: [{ repo: REPO, state, settings: state === "off" ? null : settings }, { repo: PAUSED, state: "paused", settings: { ...settings, enable_stats: false } }] };
};

/** The page with every write held until `answer`; `refuse` makes it fail. */
async function stats(start: "on" | "paused") {
  let saved: "on" | "paused" | "off" = start, refuse = false, answer!: () => void;
  const held = new Promise<void>(res => { answer = res; }); const writes: SetPrStatsInput[] = [];
  rpc.reply = async (name, input) => {
    if (name === "follow.set-pr-stats") {
      writes.push(input); await held;
      if (refuse) throw new Error("the worker is restarting");
      saved = input.enable ? "on" : input.delete ? "off" : "paused";
    }
    return view(saved);
  };
  const d = await drawn(PrStatsSettings);
  const on = () => d.find("onChange", REPO)?.props.value as boolean | undefined;
  await d.seen("the row", () => on() !== undefined);
  return { ...d, on, writes, answer: (fail = false) => { refuse = fail; answer(); }, flip: (v: boolean) => act(async () => { d.find("onChange", REPO)!.props.onChange(v); }) };
}

test("statistics: a repository's switch shows on before the worker answers, and stays on", async () => {
  const d = await stats("paused");
  try {
    await d.flip(true);
    await d.seen("on while the write is out", () => d.on() === true);
    d.answer();
    await d.settle(); await d.settle();
    assert.equal(d.on(), true);
    assert.deepEqual(d.writes, [{ repo: REPO, enable: true }]);
  } finally { d.answer(); await d.unmount(); }
});

test("statistics: turning a repository off asks first, then shows paused before the worker answers", async () => {
  const d = await stats("on");
  try {
    await d.flip(false);
    await d.settle();
    assert.equal(d.on(), true, "nothing changes before the answer to the question");
    assert.equal(d.writes.length, 0);
    await d.press("Turn off, keep data");
    await d.seen("paused while the write is out", () => d.on() === false);
    assert.deepEqual(d.writes, [{ repo: REPO, enable: false }]);
  } finally { d.answer(); await d.unmount(); }
});

test("statistics: a refused switch goes back to what the worker holds", async () => {
  const d = await stats("paused");
  try {
    await d.flip(true);
    await d.seen("on while the write is out", () => d.on() === true);
    d.answer(true);
    await d.seen("the switch back off", () => d.on() === false);
  } finally { d.answer(); await d.unmount(); }
});

test("statistics: adding a repository that is listed says whether it is on or paused", async () => {
  const d = await stats("on");
  try {
    await d.press("Another repository");
    const type = (q: string) => act(async () => { d.find("onChangeText", "Search repositories")!.props.onChangeText(q); });
    await type(REPO);
    assert.ok(d.shows(`${REPO} is already on.`), "it is on: nothing to turn on");
    await type(PAUSED);
    assert.ok(d.shows(`${PAUSED} is already listed above (paused): turn its switch on.`));
  } finally { d.answer(); await d.unmount(); }
});

test("reviewers: a repository whose last reviewer is taken out keeps its row until the page closes", async () => {
  let list: ReviewerEntry[] = [{ login: "bob", name: null }];
  rpc.reply = async (name, input) => {
    if (name === "follow.save-reviewers") list = input.reviewers;
    return { config: { version: 1, defaults: [], repos: list.length ? { [REPO]: list } : {} }, repos: [REPO] };
  };
  openFold(`reviewers.repo.${REPO}`);
  const d = await drawn(ReviewerSettings);
  try {
    await d.seen("bob", () => !!d.find("onPress", "Remove bob"));
    await d.press("Remove bob");
    await d.seen("bob gone", () => !list.length && !d.find("onPress", "Remove bob"));
    assert.ok(d.shows(REPO), "the row is still there");
    assert.ok(d.find("onPress", `Add reviewer to ${REPO}`), "still open, to add someone else");
  } finally { await d.unmount(); }
});
