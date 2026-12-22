import { createHash } from "node:crypto";
import {
  ASK, ASK_ITEMS_SYSTEM, ASK_PLAN_SYSTEM, askItemsPrompt, askItemsReplySchema, askPlanPrompt, askPlanReplySchema, askSeenPrompt, plainSays, validateCall, validateItems,
  type AskCall, type AskItem, type AskSeen,
} from "../shared/ask";
import type { ReadTool } from "../shared/brief-sources";
import { replyJson, runSteps, toStep, type Clock, type PlanStep, type SourcePlan, type StepResult } from "../shared/source-plan";
import type { AiJobs } from "./ai-jobs";
import type { SourceDirectory } from "./source-tools";

/** Changes when the server's read tools change, so its steps are worked out again then. */
export const toolsHash = (tools: readonly ReadTool[]) =>
  createHash("sha256").update(JSON.stringify(tools.map(t => [t.name, t.props, t.required, t.params ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))))).digest("hex").slice(0, 16);

export type AskPlan = SourcePlan;
/** `fixed`: the saved steps stopped working and were worked out again in this ask. */
export type AskResult = { at: string; items: AskItem[]; calls: AskCall[]; error: string | null; plan: AskPlan | null; says: string | null; fixed: boolean };
export type AskDeps = {
  tools: SourceDirectory;
  jobs: AiJobs;
  /** The model Ask runs on: the Summary's role (Settings → Agents), a fast one by default. */
  role: () => Promise<{ provider: string; model: string | null; thinking: string | null }>;
};

const oneLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0].replace(/\s+/g, " ").slice(0, 200);
/** What stopped the planner, for the row: the model's failure, or the input it couldn't fill. */
class CantLearn extends Error {}

/**
 * One Ask of one server (docs/morning-brief.md#ask). The first time, a model works out the steps: it sees the read
 * tools, asks to see a reply when it needs one (an id another tool gives), and names the morning's reads
 * (`learnSteps`). After that plain code runs the saved steps (`runSteps`) and one short call turns the replies into
 * items, checked too. When a step breaks, its lookups run again first, with no model; only if that fails does the model
 * work the steps out again, once. Never throws: a failure is the result's one-line `error`.
 */
export async function askSource(d: AskDeps, server: string, opts: { since: number; now: number; timeZone: string; plan: AskPlan | null; trigger: "developer" | "background" }): Promise<AskResult> {
  const at = new Date(opts.now).toISOString();
  const fail = (error: string, plan: AskPlan | null = null, calls: AskCall[] = []): AskResult => ({ at, items: [], calls, error, plan, says: plan?.says ?? null, fixed: false });
  try {
    const tools = await d.tools.serverTools(server);
    if (!tools.length) return fail("Its server lists no read-only tools now.");
    const hash = toolsHash(tools);
    const role = await d.role();
    const job = { provider: role.provider, model: role.model ?? undefined, thinking: role.thinking, trigger: opts.trigger } as const;
    const clock: Clock = { since: opts.since, now: opts.now };
    // Every read, a lookup's too, is checked against the tools as they are now before it runs.
    const call = async (tool: string, args: Record<string, unknown>) => {
      const v = validateCall(tools, { tool, args });
      if (!v.ok) throw new Error(v.error);
      return d.tools.callTool(server, v.call.tool, v.call.args, { reason: "morning brief ask", timeoutMs: ASK.callTimeoutMs, trigger: job.trigger });
    };
    let plan = opts.plan;
    let fixed = false;
    let reads: StepResult[] = [];
    if (plan) {
      const saved = plan;
      const old = opts.now - Date.parse(plan.at) >= ASK.planMs;
      const run = async (lookups: boolean) => { const r = await runSteps(saved.steps, { clock, lookups, call }); plan = { ...saved, hash, steps: r.steps, ...(lookups && !r.broken ? { at } : {}) }; reads = r.reads; return r.broken; };
      let broken = await run(old);
      if (broken && !old && saved.steps.some(s => s.use === "lookup")) broken = await run(true);
      // Its tools are the same and the step still fails: the server's trouble (down, signed out), nothing to work out.
      if (broken && saved.hash === hash) { if (!reads.some(r => !r.error)) return fail(`Its reads didn't run: ${broken.error}`, plan); }
      else if (broken) { ({ plan, reads } = await learnSteps(d, server, tools, { ...opts, job, clock, call, hash, before: { steps: saved.steps, broken } })); fixed = true; }
    } else ({ plan, reads } = await learnSteps(d, server, tools, { ...opts, job, clock, call, hash, before: null }));
    const calls = reads.map(r => ({ tool: r.tool, args: r.args }));
    const done = { calls, plan, says: plan.says, fixed };
    const ok = reads.filter(r => !r.error);
    if (!reads.length) return { at, items: [], error: null, ...done };
    if (!ok.length) return fail(`Its reads didn't run: ${reads[0].error}`, plan, calls);
    const r = await d.jobs.run({ name: "ask-items", outside: true, prompt: askItemsPrompt(server, ok.map(x => ({ call: { tool: x.tool, args: x.args }, reply: x.reply })), new Date(opts.since).toISOString(), at), system: ASK_ITEMS_SYSTEM, schema: askItemsReplySchema, ...job, maxPromptChars: 24_000, maxOutputChars: 6_000, timeoutMs: 90_000 });
    if (!r.ok) return fail(`The model couldn't read the replies (${r.reason}).`, plan, calls);
    return { at, items: validateItems(r.value, ok.map(x => x.reply)), error: null, ...done };
  } catch (e) { return fail(oneLine(e), opts.plan); }
}

type LearnInput = {
  since: number; now: number; timeZone: string; hash: string; clock: Clock;
  job: { provider: string; model: string | undefined; thinking: string | null; trigger: "developer" | "background" };
  call: (tool: string, args: Record<string, unknown>) => Promise<string>;
  /** Steps that stopped working, and where: the planner starts from them. */
  before: { steps: readonly PlanStep[]; broken: StepResult } | null;
};

/**
 * Works out a source's steps (a-source-is-learned-once). The model has no tools, on any provider: it names calls,
 * Follow-up checks and makes them, and shows it the replies, for at most ASK.rounds rounds. Its reads run here once, so
 * steps are kept only when they worked. Where each value came from is found by code (`toStep`); an id that no reply and
 * no tool text holds is refused.
 */
async function learnSteps(d: AskDeps, server: string, tools: readonly ReadTool[], o: LearnInput): Promise<{ plan: AskPlan; reads: StepResult[] }> {
  const at = new Date(o.now).toISOString();
  const base = askPlanPrompt(server, tools, new Date(o.since).toISOString(), at, o.timeZone)
    + (o.before ? `\n\nThese steps worked until now, then ${o.before.broken.tool} failed (${o.before.broken.error}):\n${o.before.steps.map(s => `- ${s.tool} ${JSON.stringify(s.args)}`).join("\n")}\nWork out steps that read the same things with the tools as they are now.` : "");
  const lookups: PlanStep[] = []; const replies: { step: number; reply: unknown }[] = []; const seen: AskSeen[] = [];
  let note: string | null = null;
  const look = async (s: PlanStep) => {
    const got = await o.call(s.tool, s.args).then(reply => ({ reply, error: null }), e => ({ reply: "", error: oneLine(e) }));
    seen.push({ tool: s.tool, args: s.args, ...got });
    if (!got.error) { replies.push({ step: lookups.length, reply: replyJson(got.reply) }); lookups.push(s); }
  };
  // A repair starts from what still works: the old lookups that need nothing else, asked again and shown.
  for (const s of o.before?.steps ?? []) if (s.use === "lookup" && !s.from?.some(f => "step" in f) && validateCall(tools, s).ok) await look(s);
  for (let round = 0; round <= ASK.rounds; round++) {
    const last = round === ASK.rounds;
    const r = await d.jobs.run({ name: "ask-plan", outside: true, prompt: base + askSeenPrompt(seen, note, last), system: ASK_PLAN_SYSTEM, schema: askPlanReplySchema, ...o.job, maxPromptChars: 48_000, maxOutputChars: 4_000, timeoutMs: 90_000 });
    if (!r.ok) throw new CantLearn(`The model couldn't work out what to read (${r.reason}).`);
    note = null;
    const step = (use: PlanStep["use"], c: AskCall): PlanStep | null => {
      const v = validateCall(tools, c);
      if (!v.ok) { note ??= v.error; return null; }
      const s = toStep(use, tools.find(t => t.name === v.call.tool)!, v.call.args, replies, o.clock);
      if (!s.ok) { note ??= `${v.call.tool}'s ${s.input} isn't in any reply you saw, so look it up first`; return null; }
      return s.step;
    };
    if (r.value.look.length && !r.value.reads.length && !last) {
      for (const c of r.value.look.slice(0, ASK.lookups)) {
        const s = step("lookup", c);
        if (!s) continue;
        if (seen.some(x => x.tool === s.tool && JSON.stringify(x.args) === JSON.stringify(s.args))) { note ??= `you already have ${s.tool}'s reply above`; continue; }
        await look(s);
      }
      continue;
    }
    const reads = r.value.reads.flatMap(c => step("read", c) ?? []).slice(0, ASK.calls);
    if (!reads.length && !note) return { plan: { v: 2, at, hash: o.hash, says: null, steps: [] }, reads: [] };
    if (reads.length) {
      // Only the lookups a read (or a lookup it needs) takes a value from are kept.
      const used = new Set<number>(); const need = (s: PlanStep) => { for (const f of s.from ?? []) if ("step" in f && !used.has(f.step)) { used.add(f.step); need(lookups[f.step]); } };
      reads.forEach(need);
      const kept = [...used].sort((a, b) => a - b);
      const steps = [...kept.map(i => lookups[i]), ...reads].map(s => s.from ? { ...s, from: s.from.map(f => "step" in f ? { ...f, step: kept.indexOf(f.step) } : f) } : s);
      const ran = await runSteps(steps, { clock: o.clock, lookups: false, call: o.call });
      if (ran.reads.some(x => !x.error) || last) return { plan: { v: 2, at, hash: o.hash, says: plainSays(r.value.says), steps: ran.steps }, reads: ran.reads };
      for (const x of ran.reads) seen.push({ tool: x.tool, args: x.args, reply: "", error: x.error });
    }
    if (last) break;
  }
  throw new CantLearn(note ? `Follow-up couldn't work out what to read: ${note}.` : "Follow-up couldn't work out what to read.");
}
