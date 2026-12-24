import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseReadTools, type ReadTool } from "../shared/brief-sources";
import { isWriteShaped, toolPrefix } from "../shared/source-hosts";

/**
 * Reads made by the developer's own agent CLI with no model (a-read-needs-no-model, docs/morning-brief.md#sources).
 * Each CLI is already connected and signed in to its MCP servers, and each can make a tool call itself:
 *
 * - Codex: `codex app-server` lists its servers' tools (`mcpServerStatus/list`) and calls one (`mcpServer/tool/call`).
 *   No turn starts.
 * - Claude Code: `mcp_call` on its stream-json control channel, the reply marked as not for the model. It doesn't list
 *   a tool's inputs there, so a new server's one listing turn stays in source-hosts.ts.
 * - Pi 1.0.4+: an extension of ours whose "model" is a script. It calls our one tool, which makes the planned calls.
 *   Nothing is sent to any model.
 *
 * The sign-in stays inside the CLI: Follow-up never reads its tokens. What may be called is decided here, in code: a
 * write-shaped name is refused before the CLI is started. The developer's hooks, extensions and other servers are off
 * for the run, so a read never looks like a session of theirs. Each call has its own time, so one that hangs costs only
 * itself.
 */
export type CliCall = { server: string; tool: string; args: Record<string, unknown>; timeoutMs?: number };
export type CliResult = { ok: true; text: string } | { ok: false; error: string };
/** A CLI's tools, and why each server that gave none didn't: one that never started isn't one with nothing to read. */
export type CliTools = { tools: ReadTool[]; errors: Record<string, string> };
/** A server the CLI lists: `http` when it is reached by address, else a command; `tools`: its tools' own names (Pi). */
export type CliServer = { name: string; http?: boolean; tools?: readonly string[] };
/**
 * This CLI can't make a call itself: Claude Code's reads fall back to the guarded turn, the others say to update it.
 * `old`: it said so. Not set when it only didn't answer, which may be this once.
 */
export class NoDirectReads extends Error { constructor(message: string, readonly old = true) { super(message); } }

const TIMEOUT_MS = 60_000;
/** Claude Code answers its handshake in under a second; slower than this and the round reads another way. */
const CLAUDE_HELLO_MS = 15_000;
/**
 * `others`: the CLI's servers, off for this run unless read. `startMs`: START_MS (tests). `onResult` has each call's
 * result as soon as it's there (Codex, Claude Code): a slower call, or the run failing later, never costs it.
 */
type CliOptions = { command?: string; env?: NodeJS.ProcessEnv; others?: readonly CliServer[]; startMs?: number; onResult?: (call: number, result: CliResult) => void };
/** What a run may add to its slowest call: the CLI starting, then its servers connecting. */
const START_MS = 15_000;
/** How long a CLI told to stop gets to end its servers itself, before its group is killed. */
const STOP_MS = 5_000;
/** How long what a CLI left in its group gets after it, before the group is killed. */
const GROUP_MS = 1_000;
/** Stdout kept per run: whole tool results, as the reader turn's cap. */
const MAX_BYTES = 32 << 20;
const SECOND = 1_000;
const firstLine = (s: string) => s.split("\n").map(l => l.trim()).find(Boolean)?.slice(0, 200) ?? "";
const refuseWrites = (calls: readonly CliCall[]) => { for (const c of calls) if (isWriteShaped(c.tool)) throw new Error(`${c.tool} changes things, so Follow-up never calls it.`); };
/** An MCP result's text: its text blocks (a resource's text too), else its structured content. */
function resultOf(r: unknown): CliResult {
  const o = (r ?? {}) as { content?: unknown; structuredContent?: unknown; isError?: unknown };
  const text = typeof o.content === "string" ? o.content : (Array.isArray(o.content) ? o.content : []).map(b => { const x = b as { text?: unknown; resource?: { text?: unknown } } | null, s = x?.text ?? x?.resource?.text; return typeof s === "string" ? s : ""; }).filter(Boolean).join("\n");
  if (o.isError === true) return { ok: false, error: firstLine(text) || "The tool returned an error." };
  return { ok: true, text: text || (o.structuredContent === undefined ? "" : JSON.stringify(o.structuredContent)) };
}

/** A call's own limit: its servers connect within it. */
const timeOf = (c: CliCall, o: CliOptions) => (c.timeoutMs ?? TIMEOUT_MS) + (o.startMs ?? START_MS);
/** The whole run's: never hit before a call's own. */
const runTime = (calls: readonly CliCall[], o: CliOptions) => Math.max(...calls.map(c => timeOf(c, o))) + (o.startMs ?? START_MS);
const late = (ms: number) => `It didn't answer within ${Math.round(ms / SECOND)} s.`;
/** `p`'s result, or an error once `ms` has passed, which says `said` when `ms` is only what was left of it. */
async function within<T>(p: Promise<T>, ms: number, said = ms): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([p, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(late(said))), ms); })]); } finally { clearTimeout(timer); }
}
/**
 * Ends a child: its input is closed, so it ends its own servers (each in a process group of its own, which killing the
 * child would leave running), then it is asked to stop. However it ended, what is left of its own group is asked to
 * stop too, then killed: a helper can outlive its CLI. The caller has its result already.
 */
async function stop(child: ChildProcess, cwd: string): Promise<void> {
  const gone = () => !child.pid || child.exitCode !== null || child.signalCode !== null;
  // Its exit, not its output closing: a helper may hold that open.
  const exited = new Promise<void>(r => { if (gone()) r(); else child.once("exit", () => r()); });
  /** Whether the group had anything left to signal. */
  const group = (signal: NodeJS.Signals) => { try { return process.kill(-child.pid!, signal); } catch { return false; } };
  child.stdin?.end();
  await within(exited, STOP_MS).catch(() => undefined);
  if (!gone()) { child.kill("SIGTERM"); await within(exited, STOP_MS).catch(() => undefined); }
  if (child.pid && group("SIGTERM")) { await new Promise(r => setTimeout(r, GROUP_MS)); group("SIGKILL"); }
  await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
}

/** One child speaking JSON lines, from an empty folder of its own; stopped when `use` ends. */
async function lines<T>(command: string, args: (cwd: string) => string[] | Promise<string[]>, env: NodeJS.ProcessEnv, timeoutMs: number,
  use: (io: { send(m: unknown): void; close(): void; onLine(cb: (m: Record<string, unknown>) => void): void; cwd: string; ended: Promise<string> }) => Promise<T>): Promise<T> {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "follow-up-read-")));
  let child: ChildProcess | null = null; let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    child = spawn(command, await args(cwd), { cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const p = child; const cbs: ((m: Record<string, unknown>) => void)[] = [];
    let buf = "", size = 0, err = "";
    const failed = new Promise<never>((_, reject) => {
      p.on("error", reject);
      timer = setTimeout(() => reject(new Error(late(timeoutMs))), timeoutMs);
      p.stdout!.setEncoding("utf8"); p.stdout!.on("data", (d: string) => {
        size += d.length; if (size > MAX_BYTES) return reject(new Error("Its reply is too big."));
        buf += d; if (!d.includes("\n")) return; // a long line is looked through once, when it ends
        for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) { const line = buf.slice(0, i); buf = buf.slice(i + 1); let m: unknown; try { m = JSON.parse(line); } catch { continue; } if (m && typeof m === "object") for (const cb of cbs) cb(m as Record<string, unknown>); }
      });
    });
    p.stderr!.on("data", d => { err = (err + d).slice(-2000); }); p.stdin!.on("error", () => undefined);
    const ended = new Promise<string>(r => p.on("close", () => r(firstLine(err.split("\n").reverse().join("\n")))));
    return await Promise.race([use({ send: m => { p.stdin!.write(JSON.stringify(m) + "\n"); }, close: () => { p.stdin!.end(); }, onLine: cb => { cbs.push(cb); }, cwd, ended }), failed]);
  } finally {
    if (timer) clearTimeout(timer);
    if (child) void stop(child, cwd);
    else await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ---------- Codex ----------

type CodexRpc = (method: string, params: unknown) => Promise<unknown>;
const NO_METHOD = -32601;
/**
 * Codex itself doesn't know this method. A tool's own error comes back with the server's code and words, so for a tool
 * call only a message that names the method counts.
 */
const unknownMethod = (method: string, e: { code?: number; message?: string }) =>
  (e.code === NO_METHOD && method !== "mcpServer/tool/call") || (/unknown (variant|method)/i.test(e.message ?? "") && (e.message ?? "").includes(`\`${method}\``));
/**
 * What switches servers off for one thread. Each entry is whole (a command or an address that is never used), because a
 * plugin's server isn't in Codex's own config, and there a bare `enabled` is half an entry that Codex refuses. Each is a
 * dotted key: a nested `mcp_servers` table would replace the servers given on Codex's command line (`-c`), the read one
 * included. A name with a dot in it can't be such a key, so that server stays on.
 */
const switchedOff = (servers: readonly CliServer[]) => Object.fromEntries(servers.filter(s => /^[\w-]+$/.test(s.name)).map(s => [`mcp_servers.${s.name}`, { enabled: false, ...(s.http ? { url: "http://127.0.0.1:9" } : { command: "true" }) }]));
const codexSession = <T>(o: { command?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; helloMs?: number }, use: (rpc: CodexRpc, cwd: string) => Promise<T>): Promise<T> =>
  lines(o.command ?? "codex", () => ["app-server", "--disable", "hooks"], o.env ?? process.env, o.timeoutMs ?? TIMEOUT_MS, async io => {
    let id = 0; const waiting = new Map<number, (m: Record<string, unknown>) => void>();
    io.onLine(m => {
      if (typeof m.id === "number" && m.method === undefined) { waiting.get(m.id)?.(m); waiting.delete(m.id); }
      // Codex asks something back (an approval, a form): no one is here to answer, so it is refused.
      else if (m.id !== undefined && m.method !== undefined) io.send({ id: m.id, error: { code: NO_METHOD, message: "Follow-up only reads." } });
    });
    const gone = io.ended.then(e => { throw new Error(`Codex ended early${e ? `: ${e}` : "."}`); });
    gone.catch(() => undefined);
    const rpc: CodexRpc = (method, params) => Promise.race([gone, new Promise((resolve, reject) => {
      const n = ++id;
      waiting.set(n, m => { const e = m.error as { code?: number; message?: string } | undefined; if (!e) return resolve(m.result); reject(unknownMethod(method, e) ? new NoDirectReads("Update Codex so Follow-up can read through it.") : new Error(firstLine(e.message ?? "Codex refused the request."))); });
      io.send({ id: n, method, params });
    })]);
    const hello = rpc("initialize", { clientInfo: { name: "follow_up", title: "Follow-up", version: "1" }, capabilities: { experimentalApi: true } });
    await (o.helloMs === undefined ? hello : within(hello, o.helloMs));
    io.send({ method: "initialized" });
    return use(rpc, io.cwd);
  });

/**
 * Every read tool of these Codex servers, from Codex itself: no turn, no login. `timeoutMs` is the whole wait, Codex's
 * own start included (Settings opening); without it each server gets TIMEOUT_MS once Codex has started.
 */
export function codexTools(servers: readonly string[], o: { command?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<CliTools> {
  const each = o.timeoutMs ?? TIMEOUT_MS;
  const end = performance.now() + each;
  const left = () => o.timeoutMs === undefined ? each : Math.max(0, end - performance.now());
  return codexSession({ ...o, timeoutMs: each + START_MS, helloMs: o.timeoutMs }, async rpc => {
    const errors: Record<string, string> = {};
    const tools = await Promise.all(servers.map(async server => {
      try {
        const r = await within(rpc("mcpServerStatus/list", { serverName: server, detail: "toolsAndAuthOnly" }), left(), each) as { data?: { name?: string; tools?: Record<string, unknown>; toolsError?: string | null }[] };
        const s = r?.data?.find(x => x.name === server);
        if (!s || s.toolsError) { errors[server] = firstLine(s?.toolsError ?? "") || "Codex doesn't have it now."; return []; }
        return parseReadTools(JSON.stringify(Object.values(s.tools ?? {}).map(t => ({ ...(t as object), server_name: server }))), true).filter(t => !isWriteShaped(t.name));
      } catch (e) { if (e instanceof NoDirectReads) throw e; errors[server] = firstLine((e as Error).message); return []; }
    }));
    return { tools: tools.flat(), errors };
  });
}
/** The planned calls, each on its own server and in its own time. `others`: Codex's servers, off for this run unless read. */
export async function codexReads(calls: readonly CliCall[], o: CliOptions = {}): Promise<CliResult[]> {
  refuseWrites(calls);
  return codexSession({ ...o, timeoutMs: runTime(calls, o) }, async (rpc, cwd) => {
    // A thread is what Codex hangs its connections on; no turn is ever started in it, so no model runs.
    const start = async (config: object) => await rpc("thread/start", { ephemeral: true, cwd, sandbox: "read-only", approvalPolicy: "never", config }) as { thread?: { id?: string } };
    const off = switchedOff((o.others ?? []).filter(s => !calls.some(c => c.server === s.name)));
    // A Codex that refuses to switch them off still reads: its other servers then start too, for this run.
    const t = await start(off).catch(e => { if (e instanceof NoDirectReads || !Object.keys(off).length) throw e; return start({}); });
    const threadId = t?.thread?.id;
    if (!threadId) throw new Error("Codex started no session to read through.");
    return Promise.all(calls.map((c, i) => within(rpc("mcpServer/tool/call", { threadId, server: c.server, tool: c.tool, arguments: c.args }), timeOf(c, o)).then(resultOf, (e: Error): CliResult => { if (e instanceof NoDirectReads) throw e; return { ok: false, error: firstLine(e.message) }; }).then(r => { o.onResult?.(i, r); return r; })));
  });
}

// ---------- Claude Code ----------

/** What Claude Code says on its control channel when it can hand a program the server's own reply. */
const CLAUDE_CAN = "mcp_call_result_not_for_model_v1";
export async function claudeReads(calls: readonly CliCall[], o: CliOptions & { env: NodeJS.ProcessEnv; mcp: string | null }): Promise<CliResult[]> {
  refuseWrites(calls);
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--setting-sources", "", "--disable-slash-commands", "--tools", "", ...(o.mcp ? ["--mcp-config", o.mcp] : [])];
  return lines(o.command ?? "claude", () => args, o.env, runTime(calls, o) + CLAUDE_HELLO_MS, async io => {
    let n = 0; const waiting = new Map<string, (r: { subtype?: string; response?: unknown; error?: string }) => void>();
    io.onLine(m => { const r = m.type === "control_response" ? m.response as { request_id?: string; subtype?: string; response?: unknown; error?: string } : null; if (r?.request_id) { waiting.get(r.request_id)?.(r); waiting.delete(r.request_id); } });
    let greeted = false;
    const gone = io.ended.then(e => { const why = `Claude Code ended early${e ? `: ${e}` : "."}`; throw greeted ? new Error(why) : new NoDirectReads(why, false); });
    gone.catch(() => undefined);
    const ask = (request: object) => Promise.race([gone, new Promise<{ subtype?: string; response?: unknown; error?: string }>(resolve => { const id = `fu-${++n}`; waiting.set(id, resolve); io.send({ type: "control_request", request_id: id, request }); })]);
    // One that doesn't know the handshake may stay silent: this round reads another way instead of holding the morning.
    const init = await within(ask({ subtype: "initialize" }), CLAUDE_HELLO_MS).catch(e => { throw e instanceof NoDirectReads ? e : new NoDirectReads("Claude Code didn't answer.", false); });
    const can = (init.response as { capabilities?: unknown } | undefined)?.capabilities;
    if (!Array.isArray(can) || !can.includes(CLAUDE_CAN)) throw new NoDirectReads("This Claude Code can't make a read itself.");
    greeted = true;
    return Promise.all(calls.map((c, i) => within(ask({ subtype: "mcp_call", tool: toolPrefix(c.server) + c.tool, arguments: c.args, result_not_for_model: true }), timeOf(c, o))
      .then((r): CliResult => r.subtype === "success" ? resultOf(r.response) : { ok: false, error: firstLine(r.error ?? "") || "The tool failed." }, (e: Error): CliResult => ({ ok: false, error: firstLine(e.message) })).then(r => { o.onResult?.(i, r); return r; })));
  });
}

// ---------- Pi ----------

/** Pi's name for a server's tool before it is shortened: every character but letters, digits and _ becomes _. */
export const piFlat = (server: string, tool: string) => `mcp__${server}__${tool}`.replace(/[^A-Za-z0-9_]/g, "_");
/** The name Pi gives it: over 64 characters, the first 55 and a hash of both names (Pi's createMcpToolName, 1.0.4 to 1.11.0). */
const piTool = (server: string, tool: string) => {
  const name = piFlat(server, tool);
  return name.length <= 64 ? name : `${name.slice(0, 55)}_${createHash("sha256").update(`${server}\0${tool}`).digest("hex").slice(0, 8)}`; // blind-cut-ok: Pi's own cut, matched to find its tool; no one reads it
};
const PI_SHORTENED = /^.{55}_[0-9a-f]{8}$/;
/** How Pi marks a server's tools as its own (their namespace), whatever their names were shortened to. */
const piSpace = (server: string) => `mcp__${server.replace(/-/g, "_")}`;
/** The extension Pi loads for one read run: a model that is this script, and the one tool it calls. */
export const PI_EXTENSION = `
import { readFileSync, writeFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
const job = JSON.parse(readFileSync(process.env.FOLLOW_UP_READS, "utf8"));
const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
export default function (pi) {
  let asked = false;
  pi.registerProvider("follow-up-reads", { baseUrl: "http://127.0.0.1:9", apiKey: "none", api: "follow-up-reads",
    models: [{ id: "script", name: "script", reasoning: false, input: ["text"], cost: zero, contextWindow: 100000, maxTokens: 4096 }],
    streamSimple: model => {
      const s = createAssistantMessageEventStream();
      const m = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: { ...zero, totalTokens: 0, cost: { ...zero, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
      queueMicrotask(() => {
        s.push({ type: "start", partial: m });
        if (!asked) {
          asked = true;
          const toolCall = { type: "toolCall", id: "read", name: "follow_up_read", arguments: {} };
          m.content.push(toolCall); m.stopReason = "toolUse";
          s.push({ type: "toolcall_start", contentIndex: 0, partial: m }); s.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: m }); s.push({ type: "done", reason: "toolUse", message: m });
        } else {
          m.content.push({ type: "text", text: "done" });
          s.push({ type: "text_start", contentIndex: 0, partial: m }); s.push({ type: "text_end", contentIndex: 0, content: "done", partial: m }); s.push({ type: "done", reason: "stop", message: m });
        }
        s.end();
      });
      return s;
    } });
  pi.registerTool({ name: "follow_up_read", label: "Read", description: "Follow-up's planned reads", parameters: { type: "object", properties: {} }, reachesTools: () => [],
    async execute(_id, _params, _signal, _update, ctx) {
      // A long text is also written to a file for the model, in the system's temp folder: this run's own instead, which goes
      // with it. Set only now, so the servers (started already) keep the developer's.
      process.env.TMPDIR = process.cwd();
      const of = s => pi.getAllTools().filter(t => t.namespace && t.namespace.name === s).map(t => ({ space: s, name: t.name, description: t.description, inputSchema: t.parameters, annotations: t.annotations }));
      const until = job.until || Date.now() + job.waitMs;
      // Cleared once the call answers: Pi doesn't end while a timer is left.
      const within = (c, p) => { let timer; return Promise.race([p, new Promise(r => { timer = setTimeout(r, c.ms, fail(c.late)); })]).finally(() => clearTimeout(timer)); };
      const fail = text => ({ isError: true, content: [{ type: "text", text }] });
      // Each server is waited for on its own, so one that never connects holds only its own calls
      // (reachesTools is empty for that: with "all", Pi waits for every server before it runs this).
      const ready = async s => { while (Date.now() < until && !of(s).length) await new Promise(r => setTimeout(r, 50)); return of(s); };
      const lists = new Map(job.spaces.map(s => [s, ready(s)]));
      const run = async c => {
        const tools = await lists.get(c.space);
        if (!tools.length) return fail("Pi couldn't connect to it.");
        const t = tools.find(x => x.name === c.name);
        if (!t || (t.annotations && t.annotations.readOnlyHint === false)) return fail(t ? "That tool changes things." : "Pi doesn't have that tool now.");
        const r = await ctx.executeTool(c.name, c.args);
        // The server's own result: content is Pi's text for a model, which it cuts when it is long.
        const own = r.result && r.result.structuredContent;
        return { ...(own && Array.isArray(own.content) ? own : { content: r.result && r.result.content }), isError: r.isError === true };
      };
      const results = await Promise.all(job.calls.map(c => within(c, run(c).catch(e => fail(String(e && e.message || e))))));
      const tools = (await Promise.all(lists.values())).flat();
      writeFileSync(job.out, JSON.stringify({ tools, results }), { mode: 0o600 });
      return { content: [{ type: "text", text: "ok" }] };
    } });
}
`;
type PiOut = { tools: { space: string; name: string }[]; results: unknown[] };
async function piRun(servers: readonly string[], calls: readonly CliCall[], o: CliOptions, waitMs: number, timeoutMs: number, until?: number): Promise<PiOut> {
  // Everything Pi writes and reads for this run is in the run's own folder, gone afterwards.
  const files = await mkdtemp(join(tmpdir(), "follow-up-pi-"));
  try {
    const [job, out, ext] = ["job.json", "out.json", "reads.ts"].map(f => join(files, f));
    await writeFile(ext, PI_EXTENSION, { mode: 0o600 });
    await writeFile(job, JSON.stringify({ out, waitMs, until, spaces: servers.map(piSpace), calls: calls.map(c => ({ space: piSpace(c.server), name: piTool(c.server, c.tool), args: c.args, ms: timeOf(c, o), late: late(timeOf(c, o)) })) }), { mode: 0o600 });
    let failed: Error | null = null;
    const why = await lines(o.command ?? "pi", async cwd => {
      // Pi starts every server it has on. A project entry in the run's own folder turns the ones not read off, for this run.
      const off = Object.fromEntries((o.others ?? []).filter(s => !servers.includes(s.name)).map(s => [s.name, { enabled: false }]));
      await mkdir(join(cwd, ".pi"), { mode: 0o700 });
      await writeFile(join(cwd, ".pi", "mcp.json"), JSON.stringify({ mcpServers: off }), { mode: 0o600 });
      return ["-p", "--approve", "--no-extensions", "-e", "builtin:mcp", "-e", ext, "--tools", "follow_up_read", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-session", "--model", "follow-up-reads/script", "read"];
    },
      { ...(o.env ?? process.env), FOLLOW_UP_READS: job }, timeoutMs, async io => { io.close(); return io.ended; }).catch(e => { failed = e as Error; return ""; });
    const text = await readFile(out, "utf8").catch(() => null);
    // What it wrote counts, also when Pi itself was slow to end.
    if (text === null && failed) throw failed;
    if (text === null) throw new NoDirectReads(`Pi couldn't make the read${why ? `: ${why}` : "."}`);
    return JSON.parse(text) as PiOut;
  } finally { await rm(files, { recursive: true, force: true }).catch(() => undefined); }
}
/**
 * `timeoutMs` is the whole wait, Pi's own start included (Settings opening), as codexTools. `others` has the servers'
 * tools by their own names (`pi mcp list --json`): a name Pi shortened no longer says whether the tool changes things,
 * so one that isn't among them is left out.
 */
export async function piTools(servers: readonly string[], o: CliOptions & { timeoutMs?: number } = {}): Promise<CliTools> {
  const each = o.timeoutMs ?? TIMEOUT_MS;
  // The servers' part ends a little earlier, so the ones that answered are still written down in time.
  const r = o.timeoutMs === undefined ? await piRun(servers, [], o, each, each + START_MS) : await piRun(servers, [], o, each, each, Date.now() + each * 0.9);
  const errors: Record<string, string> = {};
  const tools = servers.flatMap(server => {
    const space = piSpace(server), p = piFlat(server, ""), found = r.tools.filter(t => t.space === space);
    const own = new Map((o.others?.find(s => s.name === server)?.tools ?? []).map(t => [piTool(server, t), t]));
    const mine = found.flatMap(t => { const name = PI_SHORTENED.test(t.name) ? own.get(t.name) : t.name.slice(p.length); return name ? [{ ...t, name }] : []; });
    if (!found.length) errors[server] = "Pi couldn't connect to it.";
    else if (!mine.length) errors[server] = "Pi shortened its tools' names, so Follow-up can't tell which of them only read.";
    return parseReadTools(JSON.stringify(mine.map(t => ({ ...t, server_name: server }))), true).filter(t => !isWriteShaped(t.name));
  });
  return { tools, errors };
}
export async function piReads(calls: readonly CliCall[], o: CliOptions = {}): Promise<CliResult[]> {
  refuseWrites(calls);
  return (await piRun([...new Set(calls.map(c => c.server))], calls, o, o.startMs ?? START_MS, runTime(calls, o))).results.map(resultOf);
}
