// setup-close-is-one-hosts. Close on setup's popup was also kept as one mark per device, which every host the app shows
// reads: closing setup on one host put away another host's unfinished setup and told that host it was closed. Each
// host's copy of Follow-up is its own module over one browser storage. Fixtures are fictional.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { act, create, createElement, theme } from "./support/render";
import type { OnboardingView } from "../shared/onboarding";

const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string; input: unknown }[] };
const { SetupGate, resetSetupSession } = await import("../client/setup-gate");
const { onboardingKey } = await import("../client/install-scope");
const { setDeviceBackend, setViewStatus } = await import("../shared/settings-nav");

const underWay = (over: Partial<OnboardingView> = {}): OnboardingView => ({ install: "fresh", status: "active", step: "connect", show: true, offer: false, holdsAutoSends: false, closed: false, reopened: false, ...over });
const hosts: Record<"laptop" | "vm", OnboardingView> = { laptop: underWay(), vm: underWay() };
let on: keyof typeof hosts = "laptop"; let refuses = false;
rpc.reply = (name, input) => {
  if (name === "follow.onboarding") return hosts[on];
  if (name === "follow.set-onboarding") {
    if (refuses) throw new Error("Host unreachable");
    if ((input as { action: string }).action === "close") hosts[on] = { ...hosts[on], closed: true };
    return hosts[on];
  }
  if (name === "follow.onboarding-checks") return { checks: [], checkedAt: "2031-04-02T08:00:00.000Z" };
  if (name === "follow.works-well") return { plugins: [], canInstall: false };
  if (name === "follow.release-notes") return { version: "4.1.1", name: "Follow-up", installKind: "npm", previous: null, updatedAt: null, hostSeen: null, enable_whats_new: true, notes: [], releases: null };
  return new Promise(() => undefined);
};
const doc = new Map<string, string>();
setDeviceBackend({ get: k => doc.get(k) ?? null, set: (k, v) => { doc.set(k, v); } });

const pages = new Set<{ unmount(): void }>();
test.afterEach(async () => { await act(async () => { for (const p of pages) p.unmount(); }); pages.clear(); doc.clear(); hosts.laptop = underWay(); hosts.vm = underWay(); refuses = false; });
/** A visit to a host: its own copy of Follow-up, so its own session, over this device's one storage. */
async function visit(host: keyof typeof hosts) {
  on = host; resetSetupSession();
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  // The host's answer is in and nothing is on its way to it.
  const settled = () => act(async () => { await until(() => client.getQueryData(onboardingKey) !== undefined && client.isMutating() === 0, "the host's answer"); });
  let r!: ReturnType<typeof create>;
  const orig = console.error; console.error = () => {};
  try { await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(SetupGate, { surface: "home", theme, compact: true }))); }); await settled(); } finally { console.error = orig; }
  pages.add(r);
  const popups = () => r.root.findAll(n => typeof n.props?.title === "string" && n.props.title.startsWith("Set up Follow-up") && n.props.open === true && typeof n.props.onOpenChange === "function");
  return { open: () => popups().length === 1, close: async () => { await act(async () => { popups()[0]!.props.onOpenChange(false); }); await settled(); }, leave: async () => { await act(async () => { pages.delete(r); r.unmount(); }); } };
}

test("setup-close-is-one-hosts: closing setup on one host leaves another host's unfinished setup alone", async () => {
  const vm = await visit("vm"); assert.ok(vm.open()); await vm.close(); assert.ok(!vm.open()); await vm.leave();
  assert.equal(hosts.vm.closed, true, "the vm keeps its own Close");
  const before = rpcCalls.length;
  const laptop = await visit("laptop");
  assert.ok(laptop.open(), "the laptop's setup was never closed");
  assert.deepEqual(rpcCalls.slice(before).filter(c => c.name === "follow.set-onboarding"), [], "and nobody tells it that it was");
  assert.equal(hosts.laptop.closed, false); await laptop.leave();
  const again = await visit("vm"); assert.ok(!again.open(), "the vm's stays closed"); await again.leave();
});

test("setup-close-is-one-hosts: the mark an earlier version left on this device closes nothing", async () => {
  doc.set("follow-up.setup.closed", "1");
  const laptop = await visit("laptop");
  assert.ok(laptop.open()); assert.equal(hosts.laptop.closed, false);
});

test("setup-close-is-one-hosts: a finished host doesn't undo another host's Close", async () => {
  const vm = await visit("vm"); await vm.close(); await vm.leave();
  hosts.laptop = underWay({ status: "done", show: false });
  const laptop = await visit("laptop"); assert.ok(!laptop.open()); await laptop.leave();
  const again = await visit("vm"); assert.ok(!again.open());
});

test("setup-close-is-one-hosts: a Close the host didn't get still holds for this session, and leaves nothing on the device", async () => {
  refuses = true;
  const vm = await visit("vm"); await vm.close();
  assert.ok(!vm.open()); assert.deepEqual([...doc.keys()].filter(k => k.includes("setup")), []);
});
