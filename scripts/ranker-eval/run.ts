/**
 * Ranker model comparison (task ed84a2e5): the real ranker prompt (shared/ranker.ts rankPrompt, RANK_SYSTEM,
 * rankReplySchema) on the invented days in days.ts, through the same AiJobs runner the worker uses, scored against
 * each day's written-down truth. It spends real model calls: 10 days × runs × configs.
 *
 *   npx tsx scripts/ranker-eval/run.ts --out <dir> [--runs 3] [--configs A,B,C,D] [--days d01,d02]
 *   npx tsx scripts/ranker-eval/run.ts --report <dir>
 *
 * Writes one JSON line per call to <dir>/calls.jsonl (resumable: calls already there are skipped).
 */
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { AiJobs, defaultRunner, type Runner } from "../../server/ai-jobs";
import { emptyReasons, rankPrompt, rankReplySchema, RANK_LIMITS, RANK_STRICT, RANK_SYSTEM, type RankInputs } from "../../shared/ranker";
import { cut, DAYS, type Day } from "./days";

type Context = "small" | "large";
type Config = { id: string; label: string; provider: string; model: string; thinking: string | null; context: Context };
export const CONFIGS: Config[] = [
  { id: "A", label: "default (claude sonnet, no effort flag), today's context", provider: "claude", model: "sonnet", thinking: null, context: "small" },
  { id: "B", label: "default (claude sonnet), larger context", provider: "claude", model: "sonnet", thinking: null, context: "large" },
  { id: "C", label: "claude opus 5.5, effort low, larger context", provider: "claude", model: "claude-opus-5-5", thinking: "low", context: "large" },
  { id: "D", label: "codex gpt-6.1-sol, effort low, larger context", provider: "codex", model: "gpt-6.1-sol", thinking: "low", context: "large" },
];
/** Today's limits (RANK_LIMITS, the queue's 40, 48 h, 60k) and the larger cut. */
const CONTEXT = {
  small: { hours: 48, issues: 40, messages: RANK_LIMITS.messages, maxChars: 60_000 },
  large: { hours: 168, issues: 120, messages: 120, maxChars: 120_000 },
} as const;

function inputsFor(day: Day, context: Context): { inputs: RankInputs; prompt: string } {
  const c = CONTEXT[context];
  const inputs = cut(day, c.hours, c.issues);
  const keep = { messages: RANK_LIMITS.messages, issues: RANK_LIMITS.issues };
  // rankPrompt reads the module's limits; widen them for the large cut only, and put them back.
  Object.assign(RANK_LIMITS, { messages: c.messages, issues: Math.max(c.issues, RANK_LIMITS.issues) });
  try { return { inputs, prompt: rankPrompt(inputs, day.now.slice(0, 10), c.maxChars, [], "UTC") }; } finally { Object.assign(RANK_LIMITS, keep); }
}

/** Scores one reply against the day's truth. */
export function score(day: Day, inputs: RankInputs, value: { priorities: { workspace: string; score: number; reason: string }[] } | null) {
  if (!value) return null;
  const known = new Set(inputs.workstreams.map(w => w.id));
  const order = [...value.priorities].filter(p => known.has(p.workspace)).sort((a, b) => b.score - a.score).map(p => p.workspace);
  const top3 = order.slice(0, 3);
  const pos = (id: string) => { const i = order.indexOf(id); return i < 0 ? Infinity : i; };
  const t = day.truth;
  const pairs: [string, string][] = [[t[0], t[1]], [t[0], t[2]], [t[1], t[2]]];
  const ranked = new Set(order);
  return {
    top1: order[0] === t[0] ? 1 : 0,
    top3Hits: t.filter(id => top3.includes(id)).length,
    pairsAgree: pairs.filter(([a, b]) => pos(a) < pos(b)).length,
    avoidInTop3: (day.avoid ?? []).filter(id => top3.includes(id)).length,
    unknownIds: value.priorities.filter(p => !known.has(p.workspace)).length,
    emptyReasons: emptyReasons(value as never, inputs).length,
    unranked: inputs.workstreams.filter(w => !w.dormant && !ranked.has(w.id)).length,
    top3,
  };
}

async function run(args: Map<string, string>) {
  const out = args.get("out")!;
  await mkdir(out, { recursive: true });
  const file = join(out, args.has("latency") ? "latency.jsonl" : "calls.jsonl");
  const done = new Set((await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => { const r = JSON.parse(l); return `${r.config}|${r.day}|${r.run}`; }));
  const runs = Number(args.get("runs") ?? 3);
  const configs = CONFIGS.filter(c => !args.get("configs") || args.get("configs")!.split(",").includes(c.id));
  const days = DAYS.filter(d => !args.get("days") || args.get("days")!.split(",").some(p => d.id.startsWith(p)));
  // --latency: one call at a time, so the clock never includes a busy machine's second call.
  const jobs = new AiJobs({ logPath: null, concurrency: args.has("latency") ? 1 : 2 });
  const tasks: (() => Promise<void>)[] = [];
  for (const c of configs) for (const day of days) for (let run = 1; run <= runs; run++) {
    if (done.has(`${c.id}|${day.id}|${run}`)) continue;
    tasks.push(async () => {
      const { inputs, prompt } = inputsFor(day, c.context);
      const system = c.provider === "claude" ? RANK_SYSTEM : RANK_SYSTEM + RANK_STRICT;
      // Time the model call itself, not the wait for one of AiJobs' two slots; keep the text of a reply that fails.
      const base = defaultRunner(c.provider)!; let modelMs = 0; let text = "";
      const runner: Runner = async input => { const t = Date.now(); try { const o = await base(input); text = o.text; return o; } finally { modelMs = Date.now() - t; } };
      const r = await jobs.run({ runner,
        name: "rank-eval", trigger: "developer", outside: true, prompt, system, schema: rankReplySchema, provider: c.provider, model: c.model, thinking: c.thinking,
        maxPromptChars: CONTEXT[c.context].maxChars, maxOutputChars: 40_000, timeoutMs: 240_000,
      });
      const usage = { inputTokens: r.inputTokens ?? null, outputTokens: r.outputTokens ?? null };
      const line = { config: c.id, day: day.id, run, ok: r.ok, reason: r.ok ? null : r.reason, error: r.ok ? null : r.error, ms: modelMs, ...(r.ok ? {} : { replyHead: text.slice(0, 400) }), promptChars: prompt.length,
        costUsd: r.costUsd, ...usage, score: score(day, inputs, r.ok ? r.value as never : null) };
      await appendFile(file, JSON.stringify(line) + "\n");
      console.log(`${c.id} ${day.id} #${run} ${r.ok ? "ok" : r.reason} ${line.ms}ms ${JSON.stringify(line.score?.top3 ?? null)}`);
    });
  }
  console.log(`${tasks.length} calls to make`);
  // Two at a time (AiJobs' own cap): start them all, the runner queues.
  await Promise.all(tasks.map(t => t()));
}

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN; };

async function report(dir: string) {
  const rows = (await readFile(join(dir, "calls.jsonl"), "utf8")).split("\n").filter(Boolean).map(l => JSON.parse(l));
  // Latency from the sequential pass (--latency) when there is one: the main run's two parallel calls slow each other.
  const timed = (await readFile(join(dir, "latency.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l));
  const need = new Set(DAYS.filter(d => d.needsMore).map(d => d.id));
  const lines = ["| Config | Calls | Valid | Top-1 | Top-3 hits | Pairs in order | Top-3 hits, context days | Avoid in top 3 | Unknown ids / empty reasons / unranked | Tokens in / out (mean) | Cost per run (mean) | p50 / p95 model time |", "|" + " --- |".repeat(12)];
  for (const c of CONFIGS) {
    const rs = rows.filter(r => r.config === c.id); if (!rs.length) continue;
    const ok = rs.filter(r => r.ok && r.score);
    const sum = (f: (r: any) => number, xs = ok) => xs.reduce((a, r) => a + f(r), 0);
    const ctx = ok.filter(r => need.has(r.day));
    const mean = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => typeof x === "number"); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const tin = mean(rs.map(r => r.inputTokens)), tout = mean(rs.map(r => r.outputTokens)), cost = mean(rs.map(r => r.costUsd));
    const lat = timed.filter(r => r.config === c.id); const ms = (lat.length ? lat : rs).map(r => r.ms);
    lines.push(`| ${c.id}: ${c.label} | ${rs.length} | ${ok.length} | ${sum(r => r.score.top1)}/${ok.length} | ${sum(r => r.score.top3Hits)}/${ok.length * 3} | ${sum(r => r.score.pairsAgree)}/${ok.length * 3} | ${sum(r => r.score.top3Hits, ctx)}/${ctx.length * 3} | ${sum(r => r.score.avoidInTop3)} | ${sum(r => r.score.unknownIds)} / ${sum(r => r.score.emptyReasons)} / ${sum(r => r.score.unranked)} | ${tin == null ? "-" : Math.round(tin)} / ${tout == null ? "-" : Math.round(tout)} | ${cost == null ? "n/a" : `$${cost.toFixed(3)}`} | ${(pct(ms, 50) / 1000).toFixed(1)} s / ${(pct(ms, 95) / 1000).toFixed(1)} s |`);
  }
  const perDay = ["", "Top-3 hits per day (of 9 per config: 3 runs × 3):", "", "| Day | needs more context | " + CONFIGS.map(c => c.id).join(" | ") + " |", "|" + " --- |".repeat(CONFIGS.length + 2)];
  for (const d of DAYS) perDay.push(`| ${d.id} | ${d.needsMore ? "yes" : "no"} | ` + CONFIGS.map(c => { const rs = rows.filter(r => r.config === c.id && r.day === d.id); const ok = rs.filter(r => r.ok && r.score); return rs.length ? `${ok.reduce((a, r) => a + r.score.top3Hits, 0)}${ok.length < rs.length ? ` (${rs.length - ok.length} invalid)` : ""}` : "-"; }).join(" | ") + " |");
  const failures = rows.filter(r => !r.ok).map(r => `- ${r.config} ${r.day} #${r.run}: ${r.reason}: ${String(r.error).slice(0, 160)}`);
  console.log([...lines, ...perDay, ...(failures.length ? ["", "Invalid replies:", ...failures] : [])].join("\n"));
}

const argv = process.argv.slice(2);
const args = new Map<string, string>();
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) args.set(argv[i].slice(2), argv[i + 1]?.startsWith("--") ? "1" : argv[++i] ?? "1");
if (args.has("report")) await report(args.get("report")!);
else if (args.has("prompt")) { const d = DAYS.find(x => x.id.startsWith(args.get("prompt")!))!; console.log(inputsFor(d, (args.get("context") ?? "small") as Context).prompt); }
else await run(args);
