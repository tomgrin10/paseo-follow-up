// a-close-is-a-press: a phone sheet counts as closed by the developer only once it was drawn. On the web Paseo keeps a
// closed phone sidebar mounted as an inactive panel and answers a sheet opened there with a close at once. Follow-up's
// sidebar row mounts first, so setup and What's new were "closed" before anyone saw them: a reopened setup went back to
// finished, and the notes were marked read. The host's rule is in the stand-in (HostPanelActive, plugin-ui.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { Fragment } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import type { OnboardingView } from "../shared/onboarding";
import { NOTES_SEEN_KEY } from "../shared/changelog";
import { SETUP_CLOSED_KEY } from "../shared/setup-popup";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { until } from "./support/until";

const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string; input: unknown }[] };
const { HostPanelActive, Modal, refusals } = await import("./support/native/plugin-ui.mjs" as string) as { HostPanelActive: { Provider: unknown }; Modal: unknown; refusals: { count: number } };
const { SetupGate, resetSetupSession } = await import("../client/setup-gate");
const { WhatsNewGate } = await import("../client/release-notes");
const { REFUSED_RETRY_MS } = await import("../client/layer");
const { deviceStorage, localViewStorage, setViewStatus } = await import("../shared/settings-nav");
setViewStatus("none");

let setup: OnboardingView;
const reopened = (): OnboardingView => ({ install: "fresh", status: "active", step: "choose", show: true, offer: false, holdsAutoSends: false, closed: false, reopened: true });
const over = (): OnboardingView => ({ ...reopened(), status: "done", step: "intro", show: false, reopened: false });
rpc.reply = (name: string, input: unknown) => {
  if (name === "follow.onboarding") return setup;
  if (name === "follow.set-onboarding") { if ((input as { action: string }).action === "close") setup = over(); return setup; }
  if (name === "follow.release-notes" || name === "follow.whats-new-seen") return { version: "2.5.0", name: "Follow-up", installKind: "npm", previous: "2.4.0", updatedAt: null, hostSeen: "2.4.0", enable_whats_new: true, notes: [{ version: "2.5.0", date: "2026-11-20", items: ["A change."] }], releases: null };
  if (name === "follow.works-well") return { plugins: [], canInstall: true, checkedAt: "2026-11-26T10:00:00.000Z" };
  if (name === "follow.onboarding-checks") return { checks: [], checkedAt: "2026-11-26T10:00:00.000Z" };
  if (name === "follow.pr-workflow" || name === "follow.reviewer-settings") return { repos: [], config: { defaults: [], repos: {} } };
  if (name === "follow.agent-settings") return { roles: [], invalid: [], catalog: null };
  if (name === "follow.updates") return { installKind: "git", phase: { kind: "idle" } };
  if (name === "follow.follow-settings") return { workspaces: [], enable_follow_every: true, enable_auto_sends_default: false };
  return {};
};
/** A page that hasn't closed these notes yet. */
const seeNotesAgain = () => { delete (globalThis as Record<symbol, unknown>)[Symbol.for("paseo-follow-up.whats-new")]; for (const s of [deviceStorage, localViewStorage]) s.set(NOTES_SEEN_KEY, undefined as never); };
const calls = (name: string) => rpcCalls.filter(c => c.name === name).length;
const titles = (r: Rendered) => r.root.findAll(n => n.type === "Text" && typeof n.props.children === "string").map(n => n.props.children as string);
const setupShown = (r: Rendered) => titles(r).some(t => t.startsWith("Set up Follow-up"));
const notesShown = (r: Rendered) => titles(r).some(t => /what.s new/i.test(t));
const settle = () => act(async () => { await new Promise(res => setImmediate(res)); });
const shows = async (what: () => boolean, message: string) => { await until(async () => { await settle(); return what(); }, message); };

/** A phone: the sidebar row first, in the closed drawer Paseo keeps mounted, then Home on screen. */
async function phone(gate: unknown, { home = true, drawerOpen = false } = {}) {
  let r: Rendered | undefined;
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (o: { home: boolean; drawerOpen: boolean }) => createElement(QueryClientProvider, { client }, createElement(Fragment, null,
    createElement(HostPanelActive.Provider, { value: o.drawerOpen }, createElement(gate, { surface: "sidebar", theme, compact: true })),
    o.home ? createElement(gate, { surface: "home", theme, compact: true }) : null));
  // The sidebar is there from the start; Home's screen mounts after it.
  await act(async () => { r = create(tree({ home: false, drawerOpen })); });
  await settle();
  if (home) await act(async () => { r!.update(tree({ home, drawerOpen })); });
  await settle();
  return { r: r!, set: (o: { home: boolean; drawerOpen: boolean }) => act(async () => { r!.update(tree(o)); }) };
}
const press = (r: Rendered) => act(async () => { r.root.findAll(n => n.type === Modal && n.props.open).forEach(n => n.props.onOpenChange(false)); });

test("a reopened setup shows on Home though the closed sidebar mounted first, and nothing says it was closed", async () => {
  setup = reopened(); resetSetupSession(); deviceStorage.set(SETUP_CLOSED_KEY, null as never);
  const before = calls("follow.set-onboarding");
  const { r } = await phone(SetupGate);
  await shows(() => setupShown(r), "setup is on screen");
  assert.equal(calls("follow.set-onboarding"), before, "the refusal is not a close");
  assert.equal(setup.show, true);
  await press(r); await settle();
  assert.equal(calls("follow.set-onboarding"), before + 1, "a real close still is one");
  assert.equal(setup.show, false);
  await act(async () => { r.unmount(); });
});

test("What's new isn't marked read by a sidebar nobody sees", async () => {
  setup = over();
  const before = calls("follow.whats-new-seen");
  const { r } = await phone(WhatsNewGate);
  await shows(() => notesShown(r), "the notes are on screen");
  assert.equal(calls("follow.whats-new-seen"), before, "unseen stays unseen");
  await press(r); await settle();
  assert.equal(calls("follow.whats-new-seen"), before + 1, "closing them marks them read");
  await act(async () => { r.unmount(); });
});

test("with only the closed sidebar mounted, setup waits and shows once the sidebar opens", async () => {
  setup = reopened(); resetSetupSession(); deviceStorage.set(SETUP_CLOSED_KEY, null as never);
  const before = calls("follow.set-onboarding");
  const { r, set } = await phone(SetupGate, { home: false });
  assert.equal(setupShown(r), false);
  assert.equal(calls("follow.set-onboarding"), before, "still waiting, never closed");
  await set({ home: false, drawerOpen: true });
  await shows(() => setupShown(r), "setup shows in the open sidebar");
  await act(async () => { r.unmount(); });
});

// Setup's own reads go stale while it waits, so a retry that mounted it would read them again (invariant 18).
for (const [name, gate] of [["setup", SetupGate], ["What's new", WhatsNewGate]] as const) {
  test(`behind a closed drawer, ${name} asks the host again and again without one RPC`, async t => {
    resetSetupSession(); deviceStorage.set(SETUP_CLOSED_KEY, null as never);
    setup = gate === SetupGate ? reopened() : over();
    seeNotesAgain();
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    const pass = async (ms: number) => { await act(async () => { t.mock.timers.tick(ms); }); await settle(); };
    const first = refusals.count;
    const { r, set } = await phone(gate, { home: false });
    // The first attempt mounts the real sheet and may read, once; its replies come on mocked timers too.
    for (let i = 0; i < 20; i++) await pass(10);
    assert.ok(refusals.count > first, "the first attempt was refused");
    const before = rpcCalls.length; const asked = refusals.count;
    for (let i = 0; i < 40; i++) await pass(REFUSED_RETRY_MS);
    assert.ok(refusals.count - asked >= 20, `the host was asked again (${refusals.count - asked})`);
    assert.deepEqual(rpcCalls.slice(before).map(c => c.name), [], "and nothing was read");
    await set({ home: false, drawerOpen: true });
    for (let i = 0; i < 3; i++) await pass(REFUSED_RETRY_MS);
    assert.ok(gate === SetupGate ? setupShown(r) : notesShown(r), "it shows once the drawer opens");
    await act(async () => { r.unmount(); });
  });
}
