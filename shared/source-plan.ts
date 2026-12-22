import { z } from "zod";
import type { ReadTool } from "./brief-sources";
import { lazySchema } from "./lazy-schema";

/**
 * A source's saved steps (docs/morning-brief.md#ask): what Follow-up reads from it, as data. Plain code runs them every
 * morning; a model only writes them, once, and again when one breaks.
 *
 * - `args` always holds the last values used, so every step can run as it is.
 * - `from` says where a value comes from: an earlier step's reply (`step`, `path`), or the clock (`time`). Follow-up's
 *   own code finds both by looking for the value; a model never names one, so an id can only be one the server gave.
 * - `was` is set when the value sits inside a longer text (a query): only that part is replaced.
 * - A normal morning runs the `read` steps. The `lookup` steps run again only when a read fails or the steps are old.
 */
export type Path = (string | number)[];
export type PlanRef = { at: Path; was?: string } & ({ step: number; path: Path } | { time: "since" | "now"; as: TimeShape });
export type TimeShape = "date-time" | "date" | "seconds" | "milliseconds";
export type PlanStep = { use: "lookup" | "read"; tool: string; args: Record<string, unknown>; from?: PlanRef[] };
/** `says`: what it reads, in the model's one plain line. */
export type SourcePlan = { v: 2; at: string; hash: string; says: string | null; steps: PlanStep[] };

/** Steps kept per source, and references per step. */
export const PLAN_STEPS_MAX = 9;
/** How deep a value may sit in a reply, and values one call takes from earlier ones. */
const PATH_MAX = 12, REFS_MAX = 20;
const path = lazySchema(() => z.array(z.union([z.string().max(200), z.number().int().nonnegative()])).max(PATH_MAX));
export const planStepSchema = lazySchema(() => z.object({
  use: z.enum(["lookup", "read"]), tool: z.string().max(200), args: z.record(z.string(), z.unknown()),
  from: z.array(z.union([
    z.object({ at: path, was: z.string().max(200).optional(), step: z.number().int().nonnegative(), path }),
    z.object({ at: path, was: z.string().max(200).optional(), time: z.enum(["since", "now"]), as: z.enum(["date-time", "date", "seconds", "milliseconds"]) }),
  ])).max(REFS_MAX).optional(),
}));

/** A reply as JSON, or undefined when it isn't (a text reply gives no value to a later step). */
export function replyJson(text: string): unknown {
  try { const v: unknown = JSON.parse(text); return v !== null && typeof v === "object" ? v : undefined; } catch { return undefined; }
}

/** Every text and number in a value with its path, in order; bounded, so a huge reply can't stall the worker. */
function* leaves(v: unknown, at: Path = [], budget = { left: 20_000 }): Generator<{ path: Path; value: string | number }> {
  if (budget.left-- <= 0 || at.length > 12) return;
  if (typeof v === "string" || typeof v === "number") { yield { path: at, value: v }; return; }
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) yield* leaves(v[i], [...at, i], budget); return; }
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) yield* leaves(x, [...at, k], budget);
}
/** Where a reply holds exactly this value (the shallowest place), or null. */
export function findValue(reply: unknown, value: string | number): Path | null {
  let best: Path | null = null;
  for (const l of leaves(reply)) if (String(l.value) === String(value) && (!best || l.path.length < best.length)) best = l.path;
  return best;
}
export const valueAt = (v: unknown, p: Path): unknown => p.reduce<unknown>((x, k) => x !== null && typeof x === "object" && Object.prototype.hasOwnProperty.call(x, k) ? (x as Record<string | number, unknown>)[k] : undefined, v);
function putAt<T extends Record<string, unknown>>(root: T, p: Path, value: unknown): T {
  const [k, ...rest] = p;
  if (k === undefined) return root;
  const copy = (Array.isArray(root) ? [...root] : { ...root }) as Record<string | number, unknown>;
  copy[k] = rest.length ? putAt((copy[k] ?? {}) as Record<string, unknown>, rest, value) : value;
  return copy as T;
}

// ---------- the clock ----------

export type Clock = { since: number; now: number };
export function timeText(ms: number, as: TimeShape): string | number {
  const iso = new Date(ms).toISOString();
  return as === "date" ? iso.slice(0, 10) : as === "seconds" ? Math.floor(ms / 1000) : as === "milliseconds" ? ms : iso;
}
const DATES = /\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g;
/** Which moment a date the model wrote is: the window's start or its end, whole or as its day; null for any other date. */
function momentOf(text: string, clock: Clock): { time: "since" | "now"; as: TimeShape } | null {
  for (const time of ["since", "now"] as const) {
    if (text.length === 10) { if (text === timeText(clock[time], "date")) return { time, as: "date" }; }
    else if (Math.abs(Date.parse(text) - clock[time]) < 1000) return { time, as: "date-time" };
  }
  return null;
}
function momentOfNumber(n: number, clock: Clock): { time: "since" | "now"; as: TimeShape } | null {
  for (const time of ["since", "now"] as const) {
    if (Math.abs(n - clock[time]) < 1000) return { time, as: "milliseconds" };
    if (Math.abs(n - clock[time] / 1000) < 1) return { time, as: "seconds" };
  }
  return null;
}

// ---------- saving a step ----------

/** An input that holds an id: its value must come from somewhere real (`ownValue`). */
export const isIdInput = (name: string) => /(?:^|_)(?:id|ids|uuid|guid|key|keys)$/i.test(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2"));
/** A value the tool itself offers: one of its allowed values, or a word its own text names ("me", "all"). */
function ownValue(tool: ReadTool, input: string, value: string | number): boolean {
  const p = tool.params?.[input];
  if (p?.enum?.some(e => String(e) === String(value))) return true;
  const text = `${tool.description} ${p?.description ?? ""}`;
  return /^[A-Za-z][\w-]{0,30}$/.test(String(value)) && new RegExp(`(?<![\\w-])${String(value)}(?![\\w-])`).test(text);
}

/**
 * One call as a saved step: every value it shares with an earlier reply or the clock gets its `from`. An id that is
 * neither in a reply nor offered by the tool is refused with the input's name: a made-up id is never sent.
 */
export function toStep(use: PlanStep["use"], tool: ReadTool, args: Record<string, unknown>, earlier: readonly { step: number; reply: unknown }[], clock: Clock): { ok: true; step: PlanStep } | { ok: false; input: string } {
  const from: PlanRef[] = [];
  for (const { path: at, value } of leaves(args)) {
    const names = at.filter((k): k is string => typeof k === "string");
    const input = names.at(-1) ?? "";
    const id = isIdInput(input);
    const when = id ? null : typeof value === "number" ? momentOfNumber(value, clock) : null;
    if (when) { from.push({ at, ...when }); continue; }
    if (typeof value === "string" && !id) {
      const dates = [...new Set(value.match(DATES) ?? [])].flatMap(d => { const m = momentOf(d, clock); return m ? [{ at, ...(d === value ? {} : { was: d }), ...m }] : []; });
      from.push(...dates);
      if (dates.length && !dates[0].was) continue;
    }
    // An id, or an id inside a longer text (a query): only values long enough not to match by chance.
    let found = false;
    for (const e of [...earlier].reverse()) {
      const whole = id || String(value).length >= 4 ? findValue(e.reply, value) : null;
      if (whole) { from.push({ at, step: e.step, path: whole }); found = true; break; }
      if (id || typeof value !== "string" || value.length < 6) continue;
      for (const l of leaves(e.reply)) {
        const text = String(l.value);
        if (text.length >= 4 && isIdInput(String(l.path.filter(k => typeof k === "string").at(-1) ?? "")) && value.includes(text)) { from.push({ at, was: text, step: e.step, path: l.path }); found = true; break; }
      }
      if (found) break;
    }
    if (id && !found && !ownValue(tool, names[0] ?? input, value)) return { ok: false, input };
  }
  return { ok: true, step: { use, tool: tool.name, args, ...(from.length ? { from } : {}) } };
}

// ---------- running saved steps ----------

/**
 * The step with today's values. A time is today's. An id keeps its value while the new reply still has it (a reordered
 * list never switches someone to another one), else it is what the reply holds at `path` now; null: neither.
 */
export function withValues(step: PlanStep, replies: ReadonlyMap<number, unknown>, clock: Clock): PlanStep | null {
  let args = step.args;
  const from: PlanRef[] = [];
  for (const ref of step.from ?? []) {
    const old = valueAt(args, ref.at);
    const before = ref.was ?? old;
    let next: unknown = before;
    if ("time" in ref) next = timeText(clock[ref.time], ref.as);
    else if (replies.has(ref.step)) {
      const reply = replies.get(ref.step);
      if (!(typeof before === "string" || typeof before === "number") || !findValue(reply, before)) next = valueAt(reply, ref.path);
      if (typeof next !== "string" && typeof next !== "number") return null;
    }
    args = putAt(args, ref.at, ref.was !== undefined && typeof old === "string" ? old.split(ref.was).join(String(next)) : next);
    from.push(ref.was !== undefined ? { ...ref, was: String(next) } : ref);
  }
  return { ...step, args, ...(from.length ? { from } : {}) };
}

export type StepResult = { step: number; tool: string; args: Record<string, unknown>; reply: string; error: string | null };
/**
 * The saved steps, run by plain code: the reads with today's times; `lookups` also runs the lookups first, in order,
 * and takes their new values. `call` is the one read (checked and read-only on its own). Returns the steps as run, to keep.
 */
export async function runSteps(steps: readonly PlanStep[], opts: { clock: Clock; lookups: boolean; call: (tool: string, args: Record<string, unknown>) => Promise<string> }): Promise<{ steps: PlanStep[]; reads: StepResult[]; broken: StepResult | null }> {
  const replies = new Map<number, unknown>();
  const out = [...steps];
  const one = async (i: number): Promise<StepResult> => {
    const step = withValues(steps[i], replies, opts.clock);
    if (!step) return { step: i, tool: steps[i].tool, args: steps[i].args, reply: "", error: "What it needs from an earlier step isn't there any more." };
    out[i] = step;
    try { return { step: i, tool: step.tool, args: step.args, reply: await opts.call(step.tool, step.args), error: null }; }
    catch (e) { return { step: i, tool: step.tool, args: step.args, reply: "", error: String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200) }; }
  };
  if (opts.lookups) for (let i = 0; i < steps.length; i++) if (steps[i].use === "lookup") {
    const r = await one(i);
    if (r.error) return { steps: out, reads: [], broken: r };
    replies.set(i, replyJson(r.reply));
  }
  const reads = await Promise.all(steps.flatMap((s, i) => s.use === "read" ? [one(i)] : []));
  return { steps: out, reads, broken: reads.find(r => r.error) ?? null };
}
