// a-re-sent-ask-keeps-its-draft, the row half. 2026-12-19, the developer: the card "disappears and appears again,
// because the agent continues working and bumps it up again". An agent that keeps working and re-states the same open
// ask at each turn end (needs_you questions=["Q1"]) makes a new brief each turn; the Needs-you row that carries the ask
// must stay in its group, keep its key, its time and its place, so nothing on it remounts or moves.
import test from "node:test";
import assert from "node:assert/strict";
import { buildHome } from "../shared/home";
import { briefStep, briefSchema, type Brief } from "../shared/brief";
import { reduce, type InboxRow } from "../shared/inbox";
import type { Workspace } from "../shared/model";
import { workspace } from "./fixtures";
type Question = Workspace["questions"][number];

const NOW = Date.parse("2026-12-19T10:00:00.000Z");
const at = (m: number) => new Date(NOW + m * 60_000).toISOString();
const q = (id: string, agent: string, m: number): Question => ({ id, title: `Which cache for ${id}?`, question: "Which cache should the importer use?", background: null, big: null,
  options: [{ letter: "A", label: "In memory" }, { letter: "B", label: "On disk" }], recommend: "A", links: [], prKey: null, taskId: null, taskRevision: null, askedBy: agent,
  askedAt: at(m), mode: "stop", answer: null, closed: null } as never);
const ws = (id: string, agent: string, qs: Question[]) => workspace({ id, title: `acme ${id}`, mainAgentId: agent, questions: qs, updatedAt: at(-60) });
const content = (ask: string) => ({ source: "agent", kind: "decision", ask, context: null, decisions: [], moves: [], facts: [] }) as never;

/** One agent's entry through its turns: the brief steps and the inbox reducer, as the worker runs them. */
function agent(agentId: string, workspaceId: string) {
  let entry: InboxRow = { agentId, workspaceId, title: "Main", workspaceTitle: workspaceId, multiRoot: false, status: "idle", delegatedFrom: null, resumesAt: null,
    lastActivityAt: at(-30), needs: null, snooze: null, signedOffAt: null, undoable: false, seq: 1, muteTurn: false, enable_finish_flags: true, brief: null } as never;
  const turnEnd = (m: number, turnId: string, questionIds: string[]) => {
    const now = at(m);
    entry = { ...(reduce(entry as never, { type: "turn_end", outcome: "completed", detail: "Asked again" } as never, now) as unknown as InboxRow), status: "idle", lastActivityAt: now };
    const step = briefStep(entry.brief as Brief | null, { type: "create", id: `brief:${turnId}`, turnId, content: content("Which cache?"), flagged: true, seq: entry.seq, questionIds, workspaceId }, now);
    entry = { ...entry, brief: step.brief } as InboxRow;
  };
  const running = (m: number) => { entry = { ...entry, status: "running", lastActivityAt: at(m) }; };
  return { turnEnd, running, get row() { return entry; } };
}

test("an agent re-stating its open question each turn keeps its Needs-you row in place", () => {
  const main = agent("agent-a", "w-a");
  const other = agent("agent-b", "w-b");
  const tracked = [ws("w-a", "agent-a", [q("Q1", "agent-a", 0)]), ws("w-b", "agent-b", [q("Q2", "agent-b", 5)])];
  main.turnEnd(0, "t1", ["Q1"]);
  other.turnEnd(5, "u1", ["Q2"]);
  const view = (now: number) => {
    const home = buildHome({ now: NOW + now * 60_000, rows: [main.row, other.row], tracked, paseo: [] });
    const needs = home.groups.find(g => g.id === "needs")?.items ?? [];
    const mine = needs.find(i => i.workspaceId === "w-a");
    return { order: needs.map(i => i.key), key: mine?.key, at: mine?.at, group: mine?.group };
  };
  const before = view(6);
  assert.equal(before.group, "needs", "the ask is in Needs you");
  // The agent keeps working, then ends its turn pointing at the same open Q1.
  main.running(7);
  const during = view(8);
  main.turnEnd(9, "t2", ["Q1"]);
  const after = view(10);
  for (const [when, v] of [["while it works", during], ["after it re-states the ask", after]] as const) {
    assert.equal(v.group, "needs", `${when}: still in Needs you`);
    assert.equal(v.key, before.key, `${when}: the same row key, so nothing on it remounts`);
    assert.equal(v.at, before.at, `${when}: the row's time is the ask's, unchanged`);
    assert.deepEqual(v.order, before.order, `${when}: no row moved`);
  }
  assert.ok(briefSchema.safeParse(main.row.brief).success);
});

// The pane half: Home's pane, the panel and the Overseer's pane re-read the agent's brief under a key that carries the
// row's seq, so every inbox event (the agent working, a turn end) started a fresh query with no data: the card
// unmounted and mounted again, blinking out and back and taking the field's focus. Each keeps the agent's last brief
// on screen until the new read lands (keepAgentBrief).
test("every seq-keyed brief read keeps the agent's last brief on screen while it re-reads", async () => {
  const { readFile, readdir } = await import("node:fs/promises");
  const dir = new URL("../client/", import.meta.url);
  const reads: string[] = [];
  for (const f of await readdir(dir)) {
    if (!/\.tsx?$/.test(f)) continue;
    const src = await readFile(new URL(f, dir), "utf8");
    for (const line of src.split("\n")) if (/useQuery\(\{ queryKey: \["follow-up", "[a-z-]*brief", [^\]]*seq/.test(line)) reads.push(`${f}: ${/placeholderData: keepAgentBrief\(/.test(line) ? "kept" : "BLINKS"}`);
  }
  assert.ok(reads.length >= 3, `found the panes' brief reads: ${reads.join(", ")}`);
  assert.deepEqual(reads.filter(r => r.endsWith("BLINKS")), [], "no seq-keyed brief read drops its card while re-reading");
  const { keepAgentBrief } = await import("../shared/brief");
  const prev = { brief: { id: "brief:t1" } };
  assert.equal(keepAgentBrief("agent-a")(prev, { queryKey: ["follow-up", "home-brief", "agent-a", 3] }), prev, "the same agent's last brief stands in");
  assert.equal(keepAgentBrief("agent-b")(prev, { queryKey: ["follow-up", "home-brief", "agent-a", 3] }), undefined, "another agent's never does");
});
