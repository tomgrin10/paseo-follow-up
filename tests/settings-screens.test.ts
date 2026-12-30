import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { createElement as ce } from "react";
import { createSettings, oldAddress, OWN_SCREEN, SETTINGS_SCREEN } from "../client/settings-screens";
import { useSettingsPage } from "../client/settings-visit";
import { SETTINGS_CATEGORIES, readCategory, writeCategory, type KeyValue, type SettingsCategory } from "../shared/settings-nav";
import { FOLLOW_UP_ICON } from "../client/follow-up-icon";
import { act, create } from "./support/render";

// Follow-up's settings are a page of their own (a Paseo screen, on every Paseo version); Paseo's plugin page keeps one
// settings screen with the way there.

const store = (): KeyValue => { const data = new Map<string, string>(); return { get: k => data.get(k) ?? null, set: (k, v) => { data.set(k, v); } }; };
type Registered = { id: string; title: string; icon: unknown; Component: (props: object) => unknown };
type Opened = { screenId: string; params: Record<string, string> };
function fakeClient() {
  const screens: Registered[] = []; const opened: Opened[] = [];
  return { screens, opened, client: {
    addSettingsScreen(s: Registered) { screens.push(s); return () => { screens.splice(screens.indexOf(s), 1); }; },
    openScreen(o: Opened) { opened.push(o); },
  } as never };
}
const Door = (() => null) as never;
const HOST = "srv-dev", NEW = (id: string) => `/plugins/hosts/${HOST}/follow-up/${id}`, OLD = (id: string) => `/settings/hosts/${HOST}/plugins/follow-up/${id}`;

test("Paseo's plugin page gets one settings screen, the way to the page, on the id it always had", () => {
  for (const path of [undefined, "/", NEW(SETTINGS_SCREEN), OLD(SETTINGS_SCREEN), "/plugins/hosts/srv-dev/smart-notes/agents"]) {
    const { client, screens } = fakeClient();
    const settings = createSettings(client, Door, store(), undefined, path);
    assert.deepEqual(screens.map(s => [s.id, s.title, s.icon, s.Component]), [[SETTINGS_SCREEN, "Follow-up", FOLLOW_UP_ICON, Door]], String(path));
    settings.remove(); assert.equal(screens.length, 0);
  }
});

test("a link opens the page on its category, and every press is a new one", () => {
  for (const cat of SETTINGS_CATEGORIES) {
    const s = store(); const { client, opened } = fakeClient();
    createSettings(client, Door, s).open(cat.id);
    assert.equal(opened[0].screenId, OWN_SCREEN); assert.equal(opened[0].params.page, cat.id); assert.match(opened[0].params.n, /^\d+$/);
    assert.equal(readCategory(s), cat.id);
  }
});

test("opening settings without a category names none; a press event is not a category", () => {
  const s = store(); const { client, opened } = fakeClient(); const settings = createSettings(client, Door, s);
  settings.open(); settings.open({ nativeEvent: {} });
  assert.deepEqual(opened.map(o => Object.keys(o.params)), [["n"], ["n"]]);
  settings.open("following"); assert.equal(opened[2].params.page, "agents", "an old link to Following opens Agents");
});

test("a bookmark of a category's old address opens the page there, once; Back finds the way there", async () => {
  for (const at of [NEW, OLD]) for (const [id, page] of [["agents", "agents"], ["brief", "brief"], ["reviewers", "reviewers"], ["new", "new"], ["display", "display"], ["following", "agents"]] as const) {
    assert.deepEqual(oldAddress(at(id)), { id, category: page });
    const { client, screens, opened } = fakeClient();
    createSettings(client, Door, store(), undefined, at(id));
    assert.deepEqual(screens.map(s => s.id), [SETTINGS_SCREEN, id], "Paseo calls a screen nobody registered unavailable");
    for (let i = 0; i < 2; i++) {
      let r!: { unmount(): void };
      await act(() => { r = create(ce(screens[1].Component as never, {})) as never; });
      r.unmount();
    }
    assert.deepEqual(opened.map(o => o.params.page), [page]);
  }
  assert.equal(oldAddress(NEW("nothing-like-it")), null); assert.equal(oldAddress(undefined), null);
});

test("a link's page counts once: what was picked after it stays, on the other host and after a reload", async () => {
  const visit = globalThis as { __followUpSettingsVisit?: unknown };
  type Page = ReturnType<typeof useSettingsPage>;
  const open = async (page: SettingsCategory | null, n?: string) => {
    const at = { now: null as unknown as Page, unmount: () => {} };
    const Probe = () => { at.now = useSettingsPage(page, n); return null; };
    await act(() => { at.unmount = (create(ce(Probe)) as unknown as { unmount(): void }).unmount; });
    return at;
  };
  delete visit.__followUpSettingsVisit; writeCategory("display");
  const a = await open("agents", "1"); assert.equal(a.now.category, "agents"); assert.equal(a.now.list, false); assert.ok(a.now.fresh);
  assert.equal(readCategory(), "agents", "and is the last one shown");
  await act(() => a.now.pick("new")); assert.equal(a.now.category, "new"); a.unmount();
  // Paseo's header switches the host and keeps the address: the other host's copy mounts on the same link. Its own
  // memory of the last page may be older.
  writeCategory("general");
  const b = await open("agents", "1"); assert.equal(b.now.category, "new"); assert.equal(b.now.fresh, null);
  await act(() => b.now.pick("brief")); b.unmount();
  delete visit.__followUpSettingsVisit; // the app loaded again at that address
  const c = await open("agents", "1"); assert.equal(c.now.category, "brief"); c.unmount();
  const d = await open("agents", "2"); assert.equal(d.now.category, "agents", "the same link pressed again is a new one");
  await act(() => d.now.toList()); assert.equal(d.now.list, true, "a phone goes back to the list");
  await act(() => d.now.pick("agents")); assert.equal(d.now.list, false); d.unmount();
  const e = await open(null, "3"); assert.equal(e.now.category, "agents", "without a page: the last one"); e.unmount();
  delete visit.__followUpSettingsVisit;
});

test("every settings link names its category; nobody writes the category and then opens settings", async () => {
  // updates.tsx used to writeCategory("general") then openSettings(): on 0.16 that depended on the order of two stores.
  const files = ["index.client.tsx", ...readdirSync("client").filter(f => /\.tsx?$/.test(f)).map(f => `client/${f}`)];
  for (const file of files) {
    if (file === "client/settings-screens.ts" || file === "client/settings-visit.ts") continue;
    const source = await readFile(file, "utf8");
    assert.doesNotMatch(source, /\bwriteCategory\(/, `${file} opens settings with openSettings(category)`);
  }
  const panel = await readFile("client/panel.tsx", "utf8");
  assert.match(panel, /title="Project settings"[^\n]*onPress=\{\(\) => openSettings\("agents"\)\}/, "the panel's Project settings opens Agents, where projects are");
});
