// Invariant 300, one-eligibility-for-needs-you. Catch up dealt an agent's ask the developer had already dismissed:
// after the x on the agent's own brief card, the workspace's row (which names the main agent) still dealt that brief
// as its lead card, its x was refused ("This agent's ask is already gone from Needs you."), and the cards behind it
// (the workspace's items, an answer to read) were never dealt. The deck now reads a brief through the same check as
// Home and the side panel (`briefAsks`): only a live ask on a flagged row, not in Later, is a card.
import test from "node:test";
import assert from "node:assert/strict";
import { buildHome } from "../shared/home";
import { deckCards, needsSource, rowCards } from "../shared/catch-up";
import type { InboxRow } from "../shared/inbox";
import type { Question } from "../shared/questions";
import type { Workspace } from "../shared/model";
import { workspace } from "./fixtures";

const NOW = Date.parse("2026-11-09T09:50:00.000Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const row = (patch: Partial<InboxRow> = {}): InboxRow => ({ agentId: "main", workspaceId: "w-acme", title: "Main", workspaceTitle: "acme-billing",
  multiRoot: false, status: "idle", delegatedFrom: null, resumesAt: null, lastActivityAt: at(5), needs: null, snooze: null, signedOffAt: null, undoable: false, seq: 1, muteTurn: false,
  enable_finish_flags: true, brief: null, ...patch });
const ask = { state: "open" as const, kind: "decision" as const, source: "agent" as const, ask: "Add the retry schedule table", at: at(30) };
const flagged = { needs: { reasons: [{ reason: "finished" as const, at: at(30), detail: ask.ask, dedupeKey: "finished" }], since: at(30) } };
const q = (id: string): Question => ({ id, title: `Retry ${id}`, question: `Which retry for ${id}?`,
  options: [{ letter: "A", label: "Hourly", consequence: null }, { letter: "B", label: "Daily", consequence: null }], recommend: null, big: null, background: null, links: [],
  prKey: null, taskId: null, taskRevision: null, askedBy: "main", askedAt: at(2), mode: "decide", answer: null, closed: null }) as unknown as Question;
const ws = (questions: Question[]): Workspace => workspace({ id: "w-acme", title: "acme-billing", mainAgentId: "main", prs: [], questions });

function deck(rows: InboxRow[], w: Workspace) {
  const model = buildHome({ now: NOW, rows, tracked: [w], paseo: [] });
  const source = { model, ...needsSource(rows, () => w, NOW, () => [{ id: "R1", ask: "Why did billing retry twice?" }]) };
  const needs = model.groups.find(g => g.id === "needs")?.items ?? [];
  return { needs: needs.map(s => s.key), lead: deckCards(source).map(c => c.key), cards: needs.flatMap(s => rowCards(s, source).map(c => c.key)) };
}

test("a dismissed ask is no card: the workspace's row deals its own items and the answer", () => {
  const w = ws([q("Q1")]);
  // Flagged: the agent's row carries its ask and the workspace's question.
  const live = deck([row({ ...flagged, brief: ask })], w);
  assert.deepEqual(live.needs, ["agent:main"]);
  assert.deepEqual(live.cards, ["agent:main|brief", "agent:main|Q1", "agent:main|R1"]);
  // Dismissed (sign_off with dismissed: needs cleared, the brief stays stored as it was): the workspace's row takes over.
  const gone = deck([row({ brief: ask, signedOffAt: at(1) })], w);
  assert.deepEqual(gone.needs, ["ws:w-acme"]);
  assert.deepEqual(gone.cards, ["ws:w-acme|Q1", "ws:w-acme|R1"], "the dismissed ask is not dealt again, so nothing stands in front of Q1 and the answer");
  assert.deepEqual(gone.lead, ["ws:w-acme|Q1"]);
});

test("an ask in Later is no card on the workspace's row either", () => {
  const parked = deck([row({ ...flagged, brief: ask, snooze: { until: new Date(NOW + 3_600_000).toISOString(), at: at(1) } })], ws([q("Q1")]));
  assert.ok(!parked.cards.some(k => k.endsWith("|brief")), `no brief card: ${parked.cards.join(", ")}`);
});
