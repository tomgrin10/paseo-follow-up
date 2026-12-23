// connect-through-mcp-proxy: a tool connected through the MCP Proxy plugin works for every agent (server/mcp-proxy.ts,
// server/connect-tools.ts, client/connect-tools.tsx). MCP Proxy is played by a stand-in with its own RPCs and rows; every
// name, address and count here is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { ConnectTools } from "../server/connect-tools";
import { McpProxy, PROXY_SERVICES } from "../server/mcp-proxy";
import { LINKED_PREFIX, SourceDirectory } from "../server/source-tools";
import { EndpointUnreachable, type HttpMcpHost } from "../server/http-mcp";
import { ListedPlugin, NO_MS, RETRY_MS } from "../server/listed-plugin";
import type { AgentReader } from "../server/source-hosts";
import type { McpEndpoint } from "../shared/http-mcp";
import type { WorksState } from "../shared/works-well";
import type { ConnectRow, ConnectView } from "../shared/connect-tools";
import type { BriefSource, ReadTool, SourcesView } from "../shared/brief-sources";
import { testQueryClient } from "./support/query-client";
import { act, colors, create, createElement } from "./support/render";

const LINEAR = PROXY_SERVICES.linear!;
type ProxyRow = { id: string; scope: string; status: string; disabled: boolean; signInFailure?: string; signInCancelled?: boolean; server: { name: string; target: string; displayName?: string; groups?: string[] } };
const AT = { url: "http://127.0.0.1:43200/mcp", keyFile: "/home/alice/.paseo/endpoint.key" };

/** MCP Proxy as Follow-up meets it: installed or not, with its rows, and every call it got. */
function proxy(o: { state?: WorksState; listedHas?: boolean | null; old?: boolean; rows?: ProxyRow[]; endpoint?: McpEndpoint | null; on?: boolean } = {}) {
  const p = { state: o.state ?? "installed" as WorksState, rows: o.rows ?? [], calls: [] as { method: string; input: any }[], on: o.on ?? false, linked: null as McpEndpoint | null, installs: 0 };
  const ok = (value: unknown) => ({ status: "ok" as const, value });
  const call = async (_plugin: string, method: string, input: any) => {
    p.calls.push({ method, input });
    if (p.state !== "installed") return { status: "absent" as const, reason: "not-installed" as const };
    if (method === "mcp-proxy.endpoint") {
      if (o.old) return { status: "absent" as const, reason: "no-method" as const };
      if (input.start !== false) p.on = true;
      return ok(p.on ? AT : {});
    }
    if (method === "mcp-proxy.read") return ok({ rows: p.rows });
    if (input.action === "save") { p.rows.push({ id: `id-${input.name}`, scope: "", status: "Sign in required", disabled: false, server: input.server }); return ok({}); }
    const row = p.rows.find(r => r.id === input.id)!;
    if (input.action === "login") { row.status = "Signing in"; return ok({ url: "https://linear.example/authorize?state=1" }); }
    if (input.action === "cancelLogin") { row.status = "Sign in required"; row.signInCancelled = true; }
    return ok({});
  };
  const view = async () => ({ plugins: [{ id: "paseo-mcp-proxy", name: "MCP Proxy", line: "", state: p.state, detail: null }], canInstall: true, checkedAt: "" });
  const link = new McpProxy({
    call: call as never, listed: { has: async () => o.listedHas ?? null }, tabIn: async () => "w-assistant",
    worksWell: { view, install: async () => { p.installs++; p.state = "installing"; return view(); } },
    linked: { read: async () => ({ linked: p.linked, endpoint: o.endpoint ?? null }), set: async e => { p.linked = e; } },
  });
  return Object.assign(p, { link });
}
const row = (o: Omit<Partial<ProxyRow>, "server"> & { server?: Partial<ProxyRow["server"]> } = {}): ProxyRow => ({ id: "id-linear", scope: "", status: "Sign in required", disabled: false, ...o, server: { name: "linear", target: LINEAR.url, ...o.server } });
const methods = (p: { calls: { method: string; input: any }[] }) => p.calls.map(c => c.input.action ?? c.method);

test("MCP Proxy is offered only where it works: installed with the RPC, or listed in a version that installs and has it", async () => {
  assert.equal((await proxy().link.view())?.state, "ready");
  assert.equal(await proxy({ old: true }).link.view(), null, "too old to be read: not offered");
  assert.equal(await proxy({ state: "unknown" }).link.view(), null);
  for (const has of [false, null]) assert.equal(await proxy({ state: "absent", listedHas: has }).link.view(), null, "an install that leads nowhere is never offered");
  assert.equal((await proxy({ state: "absent", listedHas: true }).link.view())?.state, "install");
  const looked = proxy(); await looked.link.view();
  assert.equal(looked.on, false, "looking turns no endpoint on");
  await assert.rejects(proxy({ state: "absent", listedHas: false }).link.install(), /can't be installed right now/);
  // An endpoint the developer set serves alone, so only MCP Proxy's own can show what is added to MCP Proxy.
  const own = (url: string) => proxy({ on: true, endpoint: { url, keyFile: "/k", header: "Authorization" } }).link.view();
  assert.equal(await own("http://127.0.0.1:9000/mcp"), null);
  assert.equal((await own("http://localhost:43200/mcp"))?.state, "ready");
});

test("Connect adds the service once, links the endpoint by its key file, and answers the sign-in page", async () => {
  const p = proxy();
  assert.equal(await p.link.connect("linear"), "https://linear.example/authorize?state=1");
  const saved = p.calls.find(c => c.input.action === "save")!.input;
  assert.deepEqual(saved, { action: "save", scope: "", name: "linear", server: { name: "linear", displayName: "Linear", transport: "http", target: LINEAR.url, auth: "oauth" } });
  assert.deepEqual(p.linked, { ...AT, header: "Authorization" });
  await p.link.connect("linear");
  assert.equal(p.rows.length, 1, "pressed again: the same server");
  await assert.rejects(p.link.connect("slack"), /can't connect this one/);

  const there = proxy({ rows: [row({ status: "Connected" })] });
  assert.equal(await there.link.connect("linear"), null, "signed in already: nothing to open");
  assert.equal(methods(there).includes("save"), false);

  const taken = proxy({ rows: [row({ server: { name: "linear", target: "https://mcp.acme.example/" } })] });
  await taken.link.connect("linear");
  assert.deepEqual(taken.rows.map(r => r.server.name), ["linear", "linear-mcp"], "another server's name is never taken over");
});

test("a server the developer keeps to a group, or turned off, is never doubled for everyone", async () => {
  for (const [r, says] of [[row({ server: { groups: ["work"] } }), /one group of workspaces only/], [row({ disabled: true }), /turned off in MCP Proxy/]] as const) {
    const p = proxy({ rows: [r] });
    await assert.rejects(p.link.connect("linear"), says);
    assert.equal(p.rows.length, 1); assert.equal(p.on, false); assert.equal(p.linked, null);
  }
});

test("a listed version's file is read at the commit the list pins, and a failed read is not a no", async () => {
  let now = 1e12, body: string | null = 'defineRpc({ name: "mcp-proxy.read" })'; const urls: string[] = [];
  const l = new ListedPlugin({ now: () => now, fetch: async url => {
    urls.push(url);
    if (url.endsWith(".json")) return { ok: true, status: 200, text: async () => JSON.stringify({ artifact: { kind: "git", remote: "https://github.com/example/tools.git", commit: "b".repeat(40) } }) };
    return { ok: body !== null, status: body === null ? 503 : 200, text: async () => body ?? "" };
  } });
  const has = () => l.has("example/tools", "shared/contracts.ts", '"mcp-proxy.endpoint"');
  assert.equal(await has(), false);
  assert.equal(urls[1], `https://raw.githubusercontent.com/example/tools/${"b".repeat(40)}/shared/contracts.ts`);
  await has(); assert.equal(urls.length, 2, "a no is kept a while");
  now += NO_MS + 1; body = null; assert.equal(await has(), null);
  now += RETRY_MS + 1; body = 'name: "mcp-proxy.endpoint"'; assert.equal(await has(), true);
});

// ---------- the card's worker ----------
const src = (server: string, o: Partial<BriefSource> = {}): BriefSource => ({ id: `mcp:${server}`, kind: "recipe", recipe: "linear", label: server, server, via: "http", adds: "", cost: null, on: false, canToggle: true, health: "off", live: "ok", detail: null, command: null, readAt: null, readTools: 2, ...o });
function card(p: ReturnType<typeof proxy>, o: { claude?: boolean } = {}) {
  const h = { at: 1e12, sources: [] as BriefSource[], next: null as BriefSource[] | null, checks: 0 };
  const view = async (): Promise<SourcesView> => ({ sources: h.sources, host: "agent", checkedAt: null, error: null, line: { tone: "muted", text: "" }, checking: false, retrying: [], previewing: [] });
  const c = new ConnectTools({
    sources: { view, check: async () => { h.checks++; if (h.next) { h.sources = h.next; h.next = null; } }, set: async change => { h.sources = h.sources.map(s => change.on?.[s.id] ? { ...s, on: true, health: "ok" } : s); return view(); } },
    test: async () => ({ ok: true, line: "Read 23 issues" }), tested: async () => ({}), claude: async () => o.claude ?? true, mcpProxy: p.link, now: () => h.at,
  });
  return Object.assign(h, { c });
}
const by = (v: ConnectView) => Object.fromEntries(v.rows.map(r => [r.id, r.by]));

test("claude.ai first; MCP Proxy instead is one press away, says which rows go through it, and there is a way back", async () => {
  const h = card(proxy());
  await h.c.view({ look: true }); await h.c.settled();
  const first = await h.c.view();
  assert.deepEqual([first.way, first.through, first.mcpProxy?.state], ["claude", false, "ready"]);
  assert.deepEqual(by(first), { linear: "claude", slack: "claude", calendar: "claude", other: "claude" });
  assert.deepEqual(by(await h.c.choose(true)), { linear: "mcp-proxy", slack: "claude", calendar: "claude", other: "claude" }, "Slack and the calendar still connect on claude.ai");
  assert.equal((await h.c.view()).through, true, "the same in the other place");
  assert.equal(by(await h.c.choose(false)).linear, "claude");
  // Without a claude.ai account it is the way there is, and what it can't connect has no Connect.
  const none = card(proxy(), { claude: false });
  await none.c.view({ look: true }); await none.c.settled();
  const v = await none.c.view();
  assert.equal(v.through, true);
  assert.deepEqual(by(v), { linear: "mcp-proxy", slack: null, calendar: null });
});

test("the row turns green by itself as soon as MCP Proxy is signed in, whichever browser finished", async () => {
  const p = proxy(); const h = card(p);
  await h.c.view({ look: true }); await h.c.settled(); await h.c.choose(true);
  const waiting = (await h.c.start("linear")).rows[0];
  assert.deepEqual([waiting.state, waiting.url], ["waiting", "https://linear.example/authorize?state=1"]);
  const before = h.checks;
  await h.c.view(); await h.c.settled();
  assert.equal(h.checks, before, "waiting asks MCP Proxy, not every server");
  p.rows[0].status = "Connected"; h.next = [src(`${LINKED_PREFIX}linear`)];
  await h.c.view(); await h.c.settled();
  assert.equal(h.checks, before + 1, "looked at once, at once");
  assert.deepEqual((await h.c.view()).rows[0].state, "on");
});

test("a sign-in that failed says why and can be tried again; Cancel ends it in MCP Proxy too", async () => {
  const p = proxy(); const h = card(p);
  await h.c.view({ look: true }); await h.c.settled(); await h.c.choose(true);
  await h.c.start("linear");
  Object.assign(p.rows[0], { status: "Sign in required", signInFailure: "access was denied" });
  const failed = (await h.c.view()).rows[0];
  assert.deepEqual([failed.state, failed.line, failed.by], ["failed", "The sign-in didn't work: access was denied.", "mcp-proxy"]);
  delete p.rows[0].signInFailure;
  assert.equal((await h.c.start("linear")).rows[0].state, "waiting");
  assert.equal((await h.c.cancel("linear")).rows[0].state, "off");
  assert.equal(methods(p).at(-2) === "cancelLogin" || methods(p).includes("cancelLogin"), true);
});

// ---------- reading it beside the usual host ----------
const tool = (server: string, name: string): ReadTool => ({ server, name, description: "", props: ["assignee"], required: [] });
test("MCP Proxy's servers are read beside the agents' own, each through its own host", async () => {
  const asked: string[] = []; let down = false;
  const agent = { tools: async () => [tool("claude.ai Slack", "search_messages")], wantedNow: async () => new Set(["claude.ai Slack", `${LINKED_PREFIX}linear`]),
    upstreams: async () => [{ name: "claude.ai Slack", host: "claude", enabled: true, connected: true, authenticated: true, oauth: false, quarantined: false, action: null, summary: null, tools: 1 }],
    read: async (server: string, name: string) => { asked.push(`agent ${server}:${name}`); return "{}"; } } as unknown as AgentReader;
  const host = { endpoint: async () => ({ ...AT, header: "Authorization" }), tools: async () => { if (down) throw new Error("fetch failed"); return [tool("linear", "list_issues"), tool("linear", "get_issue")]; },
    call: async (server: string, name: string) => { if (down) throw new EndpointUnreachable(new Error("fetch failed")); asked.push(`proxy ${server}:${name}`); return "{}"; } } as unknown as HttpMcpHost;
  const d = new SourceDirectory(async () => { throw Object.assign(new Error("spawn mcpproxy ENOENT"), { code: "ENOENT" }); });
  d.useAgent(agent); d.useLinked(host);
  const opts = { reason: "test", timeoutMs: 1_000, trigger: "developer" as const };
  assert.equal((await d.discover()).host, "agent", "the usual host still serves");
  await d.callTool("claude.ai Slack", "search_messages", {}, opts);
  await d.call("linear", "list_issues", { assignee: "me" }, opts);
  assert.deepEqual(asked, ["agent claude.ai Slack:search_messages", "proxy linear:list_issues"]);
  assert.deepEqual((await d.upstreams()).map(u => [u.name, u.host, u.connected]), [["claude.ai Slack", "claude", true], [`${LINKED_PREFIX}linear`, "http", true]]);
  // MCP Proxy down: the others are read as before, and its own server says so instead of vanishing.
  down = true; await d.discover("always");
  assert.match((await d.upstreams()).find(u => u.host === "http")?.summary ?? "", /MCP Proxy didn't answer/);
  await d.callTool("claude.ai Slack", "search_messages", {}, opts);
  await assert.rejects(d.call("linear", "list_issues", {}, opts), /Nothing answered/);
});

// ---------- the card ----------
type Node = { type: unknown; props: Record<string, any> };
type Rendered = { root: { findAll(f: (n: Node) => boolean): Node[] }; toJSON(): unknown; unmount(): void };
const { ConnectTools: Card } = await import("../client/connect-tools");
const { registerBrowser } = await import("../client/open-link");
const client = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };
const cardRow = (id: ConnectRow["service"], o: Partial<ConnectRow> = {}): ConnectRow => ({ id, service: id, state: "off", name: null, server: null, line: null, by: "claude", url: null, ...o });
const words = (n: unknown): string => typeof n === "string" ? n : Array.isArray(n) ? n.map(words).join(" ") : n && typeof n === "object" ? words((n as { children?: unknown }).children) : "";
const buttons = (r: Rendered) => [...new Set(r.root.findAll(n => typeof n.type === "string" && typeof n.props.onPress === "function").map(n => String(n.props.accessibilityLabel)))];
const view = (o: Partial<ConnectView>): ConnectView => ({ way: "claude", looking: false, rows: [cardRow("linear"), cardRow("slack"), cardRow("calendar"), cardRow("other")], mcpProxy: { state: "ready", detail: null, tabIn: "w-assistant" }, through: false, ...o });
async function draw(v: ConnectView, use: (r: Rendered, press: (label: string) => Promise<void>, calls: unknown[]) => Promise<void>, answer: (input: unknown) => ConnectView = () => v) {
  const calls: unknown[] = [];
  client.rpc.reply = (name, input) => { if (name !== "follow.connect-tool") return v; calls.push(input); return answer(input); };
  const cache = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: Rendered;
  const tick = () => act(async () => { await new Promise(next => setTimeout(next, 0)); });
  await act(async () => { r = create(createElement(QueryClientProvider, { client: cache }, createElement(Card, { theme: { colors } as never, c: colors as never, compact: false }))); });
  for (let i = 0; i < 200 && (i < 2 || cache.isFetching()); i++) await tick();
  await tick();
  const press = async (label: string) => { const b = r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityLabel === label && typeof n.props.onPress === "function")[0]; assert.ok(b, `${label} in ${buttons(r)}`); await act(async () => { b.props.onPress({}); }); await tick(); };
  try { await use(r, press, calls); } finally { await act(() => r.unmount()); cache.clear(); }
}

test("the option sits by the only-your-Claude line, and only when it can work", async () => {
  await draw(view({}), async (r, press, calls) => {
    assert.match(words(r.toJSON()), /works only for your Claude agents\./);
    await press("Connect Linear through MCP Proxy for all your agents");
    assert.deepEqual(calls, [{ through: true }]);
  });
  await draw(view({ mcpProxy: null }), async r => { assert.doesNotMatch(words(r.toJSON()), /MCP Proxy/); });
});

test("not installed: one click installs it; the rows above keep connecting on claude.ai", async () => {
  await draw(view({ through: true, mcpProxy: { state: "install", detail: null, tabIn: null } }), async (r, press, calls) => {
    assert.match(words(r.toJSON()), /A plugin by lerenn, from Paseo's plugin list/);
    assert.match(words(r.toJSON()), /works only for your Claude agents/, "the line shows either way");
    assert.ok(buttons(r).includes("Connect: Linear") && buttons(r).includes("Not now"));
    await press("Install MCP Proxy");
    assert.deepEqual(calls, [{ install: true }]);
  });
  await draw(view({ through: true, mcpProxy: { state: "installing", detail: null, tabIn: null } }), async r => { assert.ok(!buttons(r).some(b => b === "Install MCP Proxy" || b === "Not now")); });
});

test("no claude.ai account and MCP Proxy not installed: the install is for Linear, and the line says what the others need", async () => {
  await draw(view({ way: "none", through: true, mcpProxy: { state: "install", detail: null, tabIn: null } }), async r => {
    assert.ok(buttons(r).includes("Install MCP Proxy"));
    assert.match(words(r.toJSON()), /Slack and your calendar need Claude Code signed in/); assert.doesNotMatch(words(r.toJSON()), /To connect these/);
  });
});

test("the sign-in opens in a Paseo browser tab, or in the usual browser, always one press away; both say what to do if the last page doesn't load", async () => {
  const opened: unknown[] = [];
  const url = "https://linear.example/authorize?state=1";
  const off = view({ through: true, rows: [cardRow("linear", { by: "mcp-proxy" }), cardRow("slack")] });
  const waiting = view({ through: true, rows: [cardRow("linear", { by: "mcp-proxy", state: "waiting", url }), cardRow("slack")] });
  // No Paseo browser here (a phone, a browser tab): Connect is the usual browser already, so nothing offers it "instead".
  await draw(off, async r => { assert.equal(buttons(r).some(b => /usual browser/.test(b)), false); });
  await draw(waiting, async r => { assert.ok(buttons(r).includes("Open the sign-in again: Linear")); });
  const stop = registerBrowser({ openBrowser: (i: unknown) => { opened.push(i); } });
  try {
    await draw(off, async (r, press, calls) => {
      assert.ok(buttons(r).includes("Open in your usual browser instead: Linear"), "visible before Connect is pressed");
      assert.match(words(r.toJSON()), /Linear signs in through MCP Proxy and works for all your agents\. The others connect on claude\.ai and work only for your Claude agents\./);
      await press("Connect: Linear");
      assert.deepEqual(calls, [{ service: "linear" }]);
      assert.deepEqual(opened, [{ url, workspaceId: "w-assistant" }]);
    }, () => waiting);
    await draw(waiting, async r => {
      assert.ok(buttons(r).includes("Open in your usual browser instead: Linear"));
      assert.match(words(r.toJSON()), /If the page at the end doesn't load, copy its address and paste it on MCP Proxy's page, under Linear\./);
    });
  } finally { stop(); }
  // Settings gets no browser from Paseo: once Home or a panel had one, a sign-in from there still opens in a Paseo tab.
  await draw(off, async (r, press) => {
    assert.ok(buttons(r).includes("Open in your usual browser instead: Linear"));
    opened.length = 0; await press("Connect: Linear"); assert.deepEqual(opened, [{ url, workspaceId: "w-assistant" }]);
  }, () => waiting);
});
