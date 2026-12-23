import test from "node:test";
import assert from "node:assert/strict";
import {
  countRead, inviteShown, scanCard, setupCard,
  SETUP_TOOLS, setupToolName, testLine, type ScanView,
} from "../shared/source-setup";
import { foldTurn } from "../shared/turn";
import type { BriefSource } from "../shared/brief-sources";
import { AGENT_TOOLS } from "../server/agent-actions";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Setup by conversation (docs/morning-brief.md#setup-by-conversation). Every server name, URL, port and count below is
// invented.

test("a test read is a count, never content: issues, meetings, mail, else items", () => {
  assert.deepEqual(countRead("linear", JSON.stringify({ issues: [{ id: 1 }, { id: 2 }, { id: 3 }] })), { count: 3, noun: "issues" });
  assert.deepEqual(countRead("calendar", JSON.stringify({ events: [{ summary: "Standup", start: { dateTime: "2026-03-04T09:00:00Z" } }] })), { count: 1, noun: "meetings" });
  assert.deepEqual(countRead("chat", JSON.stringify({ messages: [{ text: "a" }, { text: "b" }] })), { count: 2, noun: "messages" });
  assert.deepEqual(countRead(null, "not json"), { count: null, noun: "items" });
  assert.equal(testLine({ ok: true, count: 23, noun: "issues" }), "Read 23 issues");
  assert.equal(testLine({ ok: true, count: 1, noun: "issues" }), "Read 1 issue");
  assert.equal(testLine({ ok: true, count: null, noun: "items" }), "Read it");
  assert.equal(testLine({ ok: false, signIn: true }), "Sign in first");
  assert.equal(testLine({ ok: false, error: "The tool failed." }), "Couldn't read it: The tool failed.");
});

const src = (o: Partial<BriefSource> & Pick<BriefSource, "id" | "label">): BriefSource => ({ kind: "recipe", recipe: null, server: o.id.slice(4), via: "claude", adds: "", cost: null, on: false, canToggle: true,
  health: "off", detail: null, command: null, readAt: null, readTools: 0, ...o });

test("What I found: each server with how it's reached and its health in plain words; GitHub is already on; no concept names", () => {
  const view: ScanView = {
    sources: [
      src({ id: "mcp:claude.ai Ovenbird Tracker", label: "Linear", recipe: "linear", via: "claude", health: "off" }),
      src({ id: "mcp:claude.ai Ovenbird Chat", label: "claude.ai Ovenbird Chat", kind: "skipped", via: "claude", health: "sign-in" }),
      src({ id: "mcp:acme-cal", label: "acme-cal", kind: "skipped", via: "codex", health: "off", detail: "Reads need Claude Code or an MCP endpoint." }),
      src({ id: "gh", label: "GitHub", kind: "builtin", server: null, via: null, on: true, health: "ok" }),
      src({ id: "paseo", label: "Paseo", kind: "builtin", server: null, via: null, on: true, health: "ok", canToggle: false }),
    ],
    connectors: new Set(["claude.ai Ovenbird Tracker", "claude.ai Ovenbird Chat"]),
    tested: { "claude.ai Ovenbird Tracker": { at: "2026-03-04T09:00:00Z", line: "Read 23 issues", ok: true } },
  };
  const card = scanCard(view);
  assert.deepEqual(card.found.map(r => [r.label, r.via, r.state, r.tone]), [
    ["Ovenbird Tracker", "claude.ai connector", "Connected", "ok"],
    ["Ovenbird Chat", "claude.ai connector", "Needs sign-in", "warn"],
    ["acme-cal", "Codex", "Reads need Claude Code", "off"],
  ]);
  assert.equal(card.found[0].tested, "Read 23 issues");
  assert.equal(card.github, "Already on: merges and reviews asked of you");
  const words = JSON.stringify(card);
  assert.doesNotMatch(words, /Compass|mcpproxy|Morning brief/);
});

test("the invite: only with Follow-up data, no source ever on, never removed, and not on a host whose sources are on by default", () => {
  const base = { hasData: true, anyOn: false, everOn: false, removedAt: null, defaultsOn: false, setupOn: true };
  assert.equal(inviteShown(base), true);
  assert.equal(inviteShown({ ...base, hasData: false }), false);
  assert.equal(inviteShown({ ...base, anyOn: true }), false);
  assert.equal(inviteShown({ ...base, everOn: true }), false);
  assert.equal(inviteShown({ ...base, removedAt: "2026-03-04T09:00:00Z" }), false);
  assert.equal(inviteShown({ ...base, defaultsOn: true }), false);
  assert.equal(inviteShown({ ...base, setupOn: false }), false);
});

test("setup tool calls render as cards in the Assistant's chat, never as raw tool steps", () => {
  assert.deepEqual([...SETUP_TOOLS], ["sources_scan", "source_test", "set_compass"]);
  const scan = { found: [{ server: "acme-cal", label: "acme-cal", via: "Claude Code", state: "Connected", tone: "ok", tested: null }], github: "Already on: merges and reviews asked of you" };
  const items = [
    { type: "user_message", text: "Set up my sources" },
    { type: "tool_call", name: "mcp__paseo__follow_sources_scan", status: "completed", detail: { input: {}, output: JSON.stringify(scan) } },
    { type: "tool_call", name: "mcp__paseo__follow_source_test", status: "completed", detail: { input: { server: "acme-cal" }, output: JSON.stringify({ server: "acme-cal", label: "acme-cal", ok: true, count: 3, noun: "meetings", line: "Read 3 meetings" }) } },
    { type: "tool_call", name: "mcp__paseo__follow_source_test", status: "completed", detail: { input: { server: "acme-chat" }, output: JSON.stringify({ server: "acme-chat", label: "acme-chat", ok: false, count: null, noun: "items", line: "Couldn't read it: it timed out" }) } },
    { type: "assistant_message", text: "Calendar reads fine." },
  ];
  const turn = foldTurn(items, false, { full: true });
  const kinds = turn.rows.map(r => r.kind);
  assert.deepEqual(kinds, ["you", "setup", "setup", "reply"]);
  const cards = turn.rows.filter(r => r.kind === "setup").map(r => (r as { card: { kind: string } }).card.kind);
  // One card says what is connected: a test that passed is its green row, one that failed keeps its reason.
  assert.deepEqual(cards, ["connect", "test"]);
  // Looked at again later in the turn: the card moves down, it is never there twice.
  const again = foldTurn([...items.slice(0, 2), items[4], items[1]], false, { full: true });
  assert.deepEqual(again.rows.map(r => r.kind), ["you", "reply", "setup"]);
  // A running or failed call stays a step (nothing to draw yet), and an output that isn't the card's shape too.
  assert.equal(setupCard("source_test", { status: "running" }), null);
  assert.equal(setupCard("source_test", { status: "completed", output: "not json" }), null);
});

test("setup's Turn on is set_compass's dry run of switches only: a Ready card; any other Compass change stays a step", () => {
  const dry = (change: unknown) => ({ status: "completed", output: JSON.stringify({ dryRun: true, planId: "p2", tool: "set_compass", change }) });
  const ready = setupCard("set_compass", dry({ inputs: { on: { "mcp:acme-issues": true, "mcp:acme-cal": true, "mcp:acme-wiki": false } } }));
  assert.equal(ready?.kind, "ready");
  assert.deepEqual((ready as { rows: unknown[] }).rows, [
    { id: "mcp:acme-issues", label: "acme-issues", on: true },
    { id: "mcp:acme-cal", label: "acme-cal", on: true },
    { id: "mcp:acme-wiki", label: "acme-wiki", on: false },
  ]);
  // A source edit, a plan change or a confirmed run is no Turn on card.
  assert.equal(setupCard("set_compass", dry({ source: { label: "Planning" } })), null);
  assert.equal(setupCard("set_compass", dry({ inputs: { on: { gh: true } }, plan: { mode: "off" } })), null);
  assert.equal(setupCard("set_compass", { status: "completed", output: JSON.stringify({ done: true }) }), null);
  assert.equal(setupToolName("mcp__paseo__follow_set_compass"), "set_compass");
});

test("setup only finds connections (invariant 1298): no code adds a server to an agent CLI or signs one in, and no setup tool does", () => {
  const files = ["server", "shared", "client"].flatMap(dir => (readdirSync(dir, { recursive: true }) as string[]).filter(f => /\.(tsx?|mjs)$/.test(f)).map(f => join(dir, f)));
  assert.ok(files.length > 200, "the scan reads the source tree");
  const runs = files.filter(f => /["'`]mcp["'`]\s*,\s*["'`](?:add|add-json|login)["'`]/.test(readFileSync(f, "utf8")));
  assert.deepEqual(runs, []);
  assert.deepEqual(AGENT_TOOLS.filter(t => /^sources?_/.test(t)).sort(), ["source_test", "sources_scan"]);
  // A chat from before keeps its old setup calls: they draw as plain steps, never as a card with buttons.
  for (const old of ["source_connect", "source_sign_in"]) assert.equal(setupToolName(`mcp__paseo__follow_${old}`), null);
});
