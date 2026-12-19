import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";
import { lazySchema } from "./lazy-schema";
import { idSchema, type Obligation, type Workspace } from "./model";
import { finishedTask } from "./finished";
import { pickDisposition } from "./turn-checks.mjs";

/**
 * open-tasks-survive-compaction (S3): what another plugin needs around an agent's compaction, in one small read.
 * Smart Session's post-compaction note lists the open tasks the agent owns or is linked to, and its request_compaction
 * reply names the developer turns that have no task yet. Read-only; never wakes or messages anyone. Pure here; the
 * worker reads the state and the hook's pending-turns file (hook-state/dispositions-<agent>.json).
 */
export const OPEN_WORK = {
  /** Tasks listed whole; the rest are a count (`more`). Twelve 80-character titles stay under 1.5 KB. */
  maxTasks: 12,
  titleChars: 80,
  /** Developer turns listed; the newest win. */
  maxTurns: 8,
  wordsChars: 120,
} as const;

const STATUS = ["pending", "waiting", "working", "blocked"] as const;
export const agentOpenWorkRpc = defineRpc({
  name: "follow.agent-open-work",
  input: lazySchema(() => z.strictObject({ agentId: idSchema })),
  output: lazySchema(() => z.object({
    tasks: z.array(z.object({ id: z.string().max(8), title: z.string().max(OPEN_WORK.titleChars), status: z.enum(STATUS), why: z.enum(["owner", "linked", "main"]) })).max(OPEN_WORK.maxTasks),
    more: z.number().int().nonnegative(),
    /** Developer turns still without a task or an answer (every-developer-turn-has-a-disposition); [] while that switch is off or in its dry run. */
    undisposed: z.array(z.object({ turn: z.string().max(8), at: z.string().max(40), words: z.string().max(OPEN_WORK.wordsChars) })).max(OPEN_WORK.maxTurns),
  })),
});
export type AgentOpenWork = { tasks: Array<{ id: string; title: string; status: (typeof STATUS)[number]; why: "owner" | "linked" | "main" }>; more: number; undisposed: Array<{ turn: string; at: string; words: string }> };

const cut = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
const RANK: Record<string, number> = { working: 0, waiting: 1, blocked: 2, pending: 3 };

/**
 * Why `agentId` answers for task `o` in `w`, or null: it is the recorded owner, it is linked to it (a-hand-off-carries-
 * its-task), or it is the workspace's main agent and nobody else owns it.
 */
function whyOwned(w: Pick<Workspace, "mainAgentId">, o: Obligation, agentId: string): "owner" | "linked" | "main" | null {
  if (o.workingAgentId === agentId) return "owner";
  if (o.linked?.some(l => l.agentId === agentId)) return "linked";
  if (w.mainAgentId === agentId && (!o.workingAgentId || o.workingAgentId === w.mainAgentId)) return "main";
  return null;
}

/**
 * Whether the pending developer turns go out at all: only while "Ask for a task when a request has none" is on AND out
 * of its dry run. In the dry run the line's rule is still being judged (its replay fell on too many finished turns),
 * so nothing it flagged may reach an agent through another plugin either. Unknown counts as dry. Pure.
 */
export const turnsGoOut = (on: boolean, dryRun: boolean | undefined): boolean => on && dryRun === false;

/** The agent's open tasks in every tracked workspace, live work first, newest change first within a status. Pure. */
export function agentOpenWork(workspaces: readonly Workspace[], agentId: string, pendingFile: unknown, now: number): AgentOpenWork {
  const rows: Array<{ o: Obligation; why: "owner" | "linked" | "main" }> = [];
  for (const w of workspaces) {
    if (!w.enable_tracking || w.archived) continue;
    for (const o of w.obligations) {
      if (finishedTask(o)) continue;
      const why = whyOwned(w, o, agentId);
      if (why) rows.push({ o, why });
    }
  }
  rows.sort((a, b) => (RANK[a.o.status] ?? 9) - (RANK[b.o.status] ?? 9) || (b.o.updatedAt ?? "").localeCompare(a.o.updatedAt ?? ""));
  const shown = rows.slice(0, OPEN_WORK.maxTasks);
  const pending = pendingFile === null ? [] : pickDisposition(pendingFile, {}, now).pending as Array<{ turn: string; at: string; words?: unknown }>;
  return {
    tasks: shown.map(({ o, why }) => ({ id: o.id.slice(0, 8), title: cut(o.title, OPEN_WORK.titleChars), status: o.status as (typeof STATUS)[number], why })),
    more: rows.length - shown.length,
    undisposed: pending.slice(-OPEN_WORK.maxTurns).map(p => ({ turn: p.turn.slice(0, 8), at: String(p.at).slice(0, 40), words: cut(String(p.words ?? ""), OPEN_WORK.wordsChars) })),
  };
}
