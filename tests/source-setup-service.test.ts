import test from "node:test";
import assert from "node:assert/strict";
import { tempDir, testStore } from "./support/store-temp-dir";
import { SourceSetup, SourceSetupStore } from "../server/source-setup";
import type { BriefSource, SourcesView } from "../shared/brief-sources";
import { INVITE_KEY } from "../shared/source-setup";

// Setup by conversation's worker side. Every server, URL, port and count is invented.

const src = (o: Partial<BriefSource> & Pick<BriefSource, "id">): BriefSource => ({ kind: "skipped", recipe: null, label: o.id.slice(4), server: o.id.slice(4), via: "claude", adds: "", cost: null, on: false, canToggle: true,
  health: "off", detail: null, command: null, readAt: null, readTools: 0, ...o });

async function harness(t: import("node:test").TestContext, opts: { sources?: BriefSource[]; afterCheck?: BriefSource[]; servers?: { name: string; host: "claude" | "codex"; state: string; connector: boolean }[] } = {}) {
  const dir = await tempDir(t, "source-setup-");
  const store = testStore(SourceSetupStore, dir);
  const reads: { server: string; tool: string; args: Record<string, unknown> }[] = [];
  const checks: { list?: string; renew?: boolean }[] = [];
  const sources = opts.sources ?? [
    src({ id: "mcp:acme-issues", label: "Linear", kind: "recipe", recipe: "linear", health: "off" }),
    src({ id: "mcp:acme-cal", health: "off" }),
    src({ id: "mcp:claude.ai Acme Chat", health: "sign-in" }),
    src({ id: "mcp:acme-auth", health: "sign-in" }),
    src({ id: "gh", kind: "builtin", server: null, via: null, on: true, health: "ok", label: "GitHub" }),
  ];
  let view: SourcesView = { sources, host: "agent", checkedAt: null, error: null, line: { tone: "muted", text: "" }, checking: false, retrying: [], previewing: [] };
  let listings = 0;
  const setup = new SourceSetup({
    store,
    tools: {
      host: () => "agent",
      cached: () => ({ at: 0, host: "agent", matched: [{ server: "acme-issues", recipe: "linear", roles: { list_issues: "list_issues" }, readTools: 2 }],
        tools: [{ server: "acme-issues", name: "list_issues", description: "", props: ["assignee", "limit"], required: [] }] }),
      discover: async () => { throw new Error("not used"); },
      callTool: async (server: string, tool: string, args: Record<string, unknown>) => { reads.push({ server, tool, args }); return JSON.stringify({ issues: [{}, {}, {}] }); },
    } as never,
    sources: { view: async () => view, check: async (o: { list?: string; renew?: boolean } = {}) => { checks.push(o); if (opts.afterCheck) view = { ...view, sources: opts.afterCheck }; }, set: async () => view, settled: async () => undefined },
    reader: () => ({
      servers: async () => opts.servers ?? [
        { name: "acme-issues", host: "claude", state: "connected", connector: false }, { name: "acme-cal", host: "claude", state: "connected", connector: false },
        { name: "claude.ai Acme Chat", host: "claude", state: "sign-in", connector: true }, { name: "acme-auth", host: "claude", state: "sign-in", connector: false },
      ],
      listServers: async () => { listings++; },
    }) as never,
    now: () => Date.parse("2026-03-04T09:00:00Z"),
  });
  return { setup, reads, checks, store, listings: () => listings };
}

test("scan reads the CLIs' lists only: no listing turn, no read", async t => {
  const h = await harness(t);
  const card = await h.setup.scan();
  assert.equal(h.reads.length, 0);
  assert.equal(h.listings(), 0);
  assert.deepEqual(card.found.map(r => [r.label, r.state]), [["acme-issues", "Connected"], ["acme-cal", "Connected"], ["Acme Chat", "Needs sign-in"], ["acme-auth", "Needs sign-in"]]);
  assert.equal(card.found[2].via, "claude.ai connector");
  assert.equal(card.found[0].kind, "Linear");
});

test("test: Linear's newer server is read its own way, and an answer that can't be read isn't a pass", async t => {
  for (const [text, line] of [["page:\n offset: 0\n count: 1\n hasMore: false\nissues:\n -\n  id: uuid-1\n  title: Fix: this\n  identifier: ACME-1\n  statusType: started", "Read 1 issue"], ["Sorry, no.", "Couldn't read it: Linear's reply couldn't be read."]] as const) {
    const h = await harness(t);
    const sent: unknown[] = [];
    Object.assign((h.setup as unknown as { d: { tools: object } }).d.tools, {
      cached: () => ({ at: 0, host: "agent", matched: [{ server: "acme-issues", recipe: "linear", roles: { list_issues: "ListIssues" }, readTools: 2 }], tools: [{ server: "acme-issues", name: "ListIssues", description: "", props: ["view", "filter", "limit", "select"], required: ["view"] }] }),
      callTool: async (_s: string, _t: string, args: Record<string, unknown>) => { sent.push(Object.keys(args).sort()); return text; },
    });
    assert.equal((await h.setup.test("acme-issues")).line, line);
    assert.deepEqual(sent, [["filter", "limit", "select", "view"]]);
  }
});
test("test: one read of that server, fitted to its tool, kept as a count; a server needing sign-in isn't read", async t => {
  const h = await harness(t);
  const r = await h.setup.test("acme-issues");
  assert.equal(r.line, "Read 3 issues");
  assert.deepEqual(h.reads, [{ server: "acme-issues", tool: "list_issues", args: { assignee: "me", limit: 25 } }]);
  assert.equal((await h.store.read()).tested["acme-issues"]?.line, "Read 3 issues");
  const s = await h.setup.test("claude.ai Acme Chat");
  assert.equal(s.line, "Sign in first");
  assert.equal(h.reads.length, 1);
  // A found server no turn has looked at gets its one listing turn first (the developer's explicit test).
  await h.setup.test("acme-cal");
  assert.equal(h.listings(), 1);
  await assert.rejects(h.setup.test("nope"), /isn't one of the servers/);
});

test("the invite: shown until a source is on or it's removed; Remove is recorded and Undo brings it back", async t => {
  const h = await harness(t);
  const ctx = { hasData: true, anyOn: false, defaultsOn: false, setupOn: true };
  assert.equal((await h.setup.invite(ctx))?.key, INVITE_KEY);
  await h.setup.removeInvite();
  assert.equal(await h.setup.invite(ctx), null);
  await assert.rejects(h.setup.removeInvite(), /already removed/);
  await h.setup.removeInvite(true);
  assert.ok(await h.setup.invite(ctx));
  await h.setup.noteOn();
  assert.equal(await h.setup.invite(ctx), null, "a source turned on once: never again, even if turned off later");
});

test("the invite's age is from when it first showed, never a fixed date (2026-12-09: a new host read 62d)", async t => {
  const h = await harness(t);
  const ctx = { hasData: true, anyOn: false, defaultsOn: false, setupOn: true };
  const first = await h.setup.invite(ctx);
  assert.equal(first?.since, "2026-03-04T09:00:00.000Z");
  assert.equal((await h.setup.invite(ctx))?.since, first?.since, "the same row keeps its time");
});

test("setup after a sign-in elsewhere (2026-12-20: /mcp signed in, source_test still said Sign in first): health is asked again before Sign in first", async t => {
  const linear = (health: BriefSource["health"]) => src({ id: "mcp:acme-issues", label: "Linear", kind: "recipe", recipe: "linear", health });
  const h = await harness(t, { sources: [linear("sign-in")], afterCheck: [linear("off")] });
  const r = await h.setup.test("acme-issues");
  assert.equal(r.line, "Read 3 issues");
  assert.equal(h.reads.length, 1);
  // A check already running may hold the old health: the new one runs after it, and lists nothing.
  assert.deepEqual(h.checks, [{ list: "none", renew: true }]);
});

test("a failed listing turn says why, never \"no tools\" (2026-12-20: a signed-out CLI read as no tools)", async t => {
  const h = await harness(t, { sources: [src({ id: "mcp:acme-cal", adds: "Couldn't list its tools: Claude returned no reply (Not logged in · Please run /login)." })] });
  const r = await h.setup.test("acme-cal");
  assert.equal(r.ok, false);
  assert.match(r.line, /Not logged in/);
});
