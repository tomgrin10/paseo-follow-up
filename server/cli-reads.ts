import { spawn, type ChildProcess } from "node:child_process";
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
 * write-shaped name is refused before the CLI is started. Only the servers being read start, and the developer's hooks
 * and extensions are off for the run, so a read never looks like a session of theirs.
 */
export type CliCall = { server: string; tool: string; args: Record<string, unknown> };
export type CliResult = { ok: true; text: string } | { ok: false; error: string };
/** This CLI can't make a call itself (too old): Claude Code's reads fall back to the guarded turn, the others say to update it. */
export class NoDirectReads extends Error {}

/** `others`: the CLI's other servers, kept from starting for this run. */
type CliOptions = { command?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; others?: readonly string[] };
const TIMEOUT_MS = 60_000;
/** Claude Code answers its handshake in under a second; slower than this and it's one that never will. */
const CLAUDE_HELLO_MS = 15_000;
/** How long a Pi run waits for its servers to connect; one that doesn't fails only its own reads. */
const PI_CONNECT_MS = 15_000;
/** Stdout kept per run: whole tool results, as the reader turn's cap. */
const MAX_BYTES = 32 << 20;
const SECOND = 1_000;
const firstLine = (s: string) => s.split("\n").map(l => l.trim()).find(Boolean)?.slice(0, 200) ?? "";
const refuseWrites = (calls: readonly CliCall[]) => { for (const c of calls) if (isWriteShaped(c.tool)) throw new Error(`${c.tool} changes things, so Follow-up never calls it.`); };
/** An MCP result's text: its text blocks, else its structured content. */
function resultOf(r: unknown): CliResult {
  const o = (r ?? {}) as { content?: unknown; structuredContent?: unknown; isError?: unknown };
  const text = typeof o.content === "string" ? o.content : (Array.isArray(o.content) ? o.content : []).map(b => typeof (b as { text?: unknown })?.text === "string" ? (b as { text: string }).text : "").filter(Boolean).join("\n");
  if (o.isError === true) return { ok: false, error: firstLine(text) || "The tool returned an error." };
  return { ok: true, text: text || (o.structuredContent === undefined ? "" : JSON.stringify(o.structuredContent)) };
}

/** One child speaking JSON lines, from an empty folder of its own; killed with its whole group when `use` ends. */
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
      timer = setTimeout(() => reject(new Error(`It didn't answer within ${Math.round(timeoutMs / SECOND)} s.`)), timeoutMs);
      p.stdout!.setEncoding("utf8"); p.stdout!.on("data", (d: string) => {
        size += d.length; if (size > MAX_BYTES) return reject(new Error("Its reply is too big."));
        buf += d;
        for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) { const line = buf.slice(0, i); buf = buf.slice(i + 1); let m: unknown; try { m = JSON.parse(line); } catch { continue; } if (m && typeof m === "object") for (const cb of cbs) cb(m as Record<string, unknown>); }
      });
    });
    p.stderr!.on("data", d => { err = (err + d).slice(-2000); }); p.stdin!.on("error", () => undefined);
    const ended = new Promise<string>(r => p.on("close", () => r(firstLine(err.split("\n").reverse().join("\n")))));
    return await Promise.race([use({ send: m => { p.stdin!.write(JSON.stringify(m) + "\n"); }, close: () => { p.stdin!.end(); }, onLine: cb => { cbs.push(cb); }, cwd, ended }), failed]);
  } finally {
    if (timer) clearTimeout(timer);
    if (child?.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
    await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ---------- Codex ----------

type CodexRpc = (method: string, params: unknown) => Promise<unknown>;
const NO_METHOD = -32601;
const codexSession = <T>(o: { command?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }, use: (rpc: CodexRpc, cwd: string) => Promise<T>): Promise<T> =>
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
      waiting.set(n, m => { const e = m.error as { code?: number; message?: string } | undefined; if (!e) return resolve(m.result); reject(e.code === NO_METHOD || /unknown variant|unknown method/i.test(e.message ?? "") ? new NoDirectReads("Update Codex so Follow-up can read through it.") : new Error(firstLine(e.message ?? "Codex refused the request."))); });
      io.send({ id: n, method, params });
    })]);
    await rpc("initialize", { clientInfo: { name: "follow_up", title: "Follow-up", version: "1" }, capabilities: { experimentalApi: true } });
    io.send({ method: "initialized" });
    return use(rpc, io.cwd);
  });

/** Every read tool of these Codex servers, from Codex itself: no turn, no login. */
export function codexTools(servers: readonly string[], o: { command?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<ReadTool[]> {
  return codexSession(o, async rpc => (await Promise.all(servers.map(async server => {
    const r = await rpc("mcpServerStatus/list", { serverName: server, detail: "toolsAndAuthOnly" }) as { data?: { name?: string; tools?: Record<string, unknown> }[] };
    const tools = Object.values(r?.data?.find(s => s.name === server)?.tools ?? {});
    return parseReadTools(JSON.stringify(tools.map(t => ({ ...(t as object), server_name: server })))).filter(t => !isWriteShaped(t.name));
  }))).flat());
}
/** The planned calls, each on its own server. */
export async function codexReads(calls: readonly CliCall[], o: CliOptions = {}): Promise<CliResult[]> {
  refuseWrites(calls);
  return codexSession(o, async (rpc, cwd) => {
    // A thread is what Codex hangs its connections on; no turn is ever started in it, so no model runs.
    const off = Object.fromEntries((o.others ?? []).filter(s => !calls.some(c => c.server === s)).map(s => [`mcp_servers.${s}.enabled`, false]));
    const t = await rpc("thread/start", { ephemeral: true, cwd, sandbox: "read-only", approvalPolicy: "never", config: off }) as { thread?: { id?: string } };
    const threadId = t?.thread?.id;
    if (!threadId) throw new Error("Codex started no session to read through.");
    return Promise.all(calls.map(c => rpc("mcpServer/tool/call", { threadId, server: c.server, tool: c.tool, arguments: c.args }).then(resultOf, (e: Error): CliResult => { if (e instanceof NoDirectReads) throw e; return { ok: false, error: firstLine(e.message) }; })));
  });
}

// ---------- Claude Code ----------

/** What Claude Code says on its control channel when it can hand a program the server's own reply. */
const CLAUDE_CAN = "mcp_call_result_not_for_model_v1";
export async function claudeReads(calls: readonly CliCall[], o: { command?: string; env: NodeJS.ProcessEnv; mcp: string | null; timeoutMs?: number }): Promise<CliResult[]> {
  refuseWrites(calls);
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--setting-sources", "", "--disable-slash-commands", "--tools", "", ...(o.mcp ? ["--mcp-config", o.mcp] : [])];
  return lines(o.command ?? "claude", () => args, o.env, o.timeoutMs ?? TIMEOUT_MS, async io => {
    let n = 0; const waiting = new Map<string, (r: { subtype?: string; response?: unknown; error?: string }) => void>();
    io.onLine(m => { const r = m.type === "control_response" ? m.response as { request_id?: string; subtype?: string; response?: unknown; error?: string } : null; if (r?.request_id) { waiting.get(r.request_id)?.(r); waiting.delete(r.request_id); } });
    const gone = io.ended.then(e => { throw new NoDirectReads(`Claude Code ended early${e ? `: ${e}` : "."}`); });
    gone.catch(() => undefined);
    const ask = (request: object) => Promise.race([gone, new Promise<{ subtype?: string; response?: unknown; error?: string }>(resolve => { const id = `fu-${++n}`; waiting.set(id, resolve); io.send({ type: "control_request", request_id: id, request }); })]);
    // One that doesn't know the handshake may stay silent: it reads another way instead of holding the morning.
    let timer: NodeJS.Timeout | undefined;
    const init = await Promise.race([ask({ subtype: "initialize" }), new Promise<never>((_, no) => { timer = setTimeout(() => no(new NoDirectReads("Claude Code didn't answer.")), Math.min(CLAUDE_HELLO_MS, o.timeoutMs ?? TIMEOUT_MS)); })]).finally(() => clearTimeout(timer));
    const can = (init.response as { capabilities?: unknown } | undefined)?.capabilities;
    if (!Array.isArray(can) || !can.includes(CLAUDE_CAN)) throw new NoDirectReads("This Claude Code can't make a read itself.");
    return Promise.all(calls.map(async c => {
      const r = await ask({ subtype: "mcp_call", tool: toolPrefix(c.server) + c.tool, arguments: c.args, result_not_for_model: true });
      return r.subtype === "success" ? resultOf(r.response) : { ok: false as const, error: firstLine(r.error ?? "") || "The tool failed." };
    }));
  });
}

// ---------- Pi ----------

/** Pi's name for a server's tool: every character but letters, digits and _ becomes _. */
export const piTool = (server: string, tool: string) => `mcp__${server.replace(/[^A-Za-z0-9_]/g, "_")}__${tool.replace(/[^A-Za-z0-9_]/g, "_")}`;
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
  pi.registerTool({ name: "follow_up_read", label: "Read", description: "Follow-up's planned reads", parameters: { type: "object", properties: {} }, reachesTools: () => "all",
    async execute(_id, _params, _signal, _update, ctx) {
      const mine = () => pi.getAllTools().filter(t => job.prefixes.some(p => t.name.startsWith(p)));
      const until = Date.now() + job.waitMs;
      while (Date.now() < until && !job.prefixes.every(p => mine().some(t => t.name.startsWith(p)))) await new Promise(r => setTimeout(r, 50));
      const tools = mine().map(t => ({ name: t.name, description: t.description, inputSchema: t.parameters, annotations: t.annotations }));
      const results = await Promise.all(job.calls.map(async c => {
        const t = tools.find(x => x.name === c.name);
        if (!t || (t.annotations && t.annotations.readOnlyHint === false)) return { isError: true, content: [{ type: "text", text: t ? "That tool changes things." : "Pi doesn't have that tool now." }] };
        const r = await ctx.executeTool(c.name, c.args);
        return { isError: r.isError === true, content: r.result && r.result.content };
      }));
      writeFileSync(job.out, JSON.stringify({ tools, results }), { mode: 0o600 });
      return { content: [{ type: "text", text: "ok" }] };
    } });
}
`;
type PiOut = { tools: { name: string }[]; results: unknown[] };
async function piRun(servers: readonly string[], calls: readonly CliCall[], o: CliOptions): Promise<PiOut> {
  // Everything Pi writes and reads for this run is in the run's own folder, gone afterwards.
  const files = await mkdtemp(join(tmpdir(), "follow-up-pi-"));
  try {
    const [job, out, ext] = ["job.json", "out.json", "reads.ts"].map(f => join(files, f));
    await writeFile(ext, PI_EXTENSION, { mode: 0o600 });
    await writeFile(job, JSON.stringify({ out, waitMs: PI_CONNECT_MS, prefixes: servers.map(s => piTool(s, "")), calls: calls.map(c => ({ name: piTool(c.server, c.tool), args: c.args })) }), { mode: 0o600 });
    const why = await lines(o.command ?? "pi", async cwd => {
      // Pi starts every server it has on. A project entry in the run's own folder turns the ones not read off, for this run.
      const off = Object.fromEntries((o.others ?? []).filter(s => !servers.includes(s)).map(s => [s, { enabled: false }]));
      await mkdir(join(cwd, ".pi"), { mode: 0o700 });
      await writeFile(join(cwd, ".pi", "mcp.json"), JSON.stringify({ mcpServers: off }), { mode: 0o600 });
      return ["-p", "--approve", "--no-extensions", "-e", "builtin:mcp", "-e", ext, "--tools", "follow_up_read", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-session", "--model", "follow-up-reads/script", "read"];
    },
      { ...(o.env ?? process.env), FOLLOW_UP_READS: job }, o.timeoutMs ?? TIMEOUT_MS, async io => { io.close(); return io.ended; });
    const text = await readFile(out, "utf8").catch(() => null);
    if (text === null) throw new NoDirectReads(`Pi couldn't make the read${why ? `: ${why}` : "."}`);
    return JSON.parse(text) as PiOut;
  } finally { await rm(files, { recursive: true, force: true }).catch(() => undefined); }
}
export async function piTools(servers: readonly string[], o: CliOptions = {}): Promise<ReadTool[]> {
  const r = await piRun(servers, [], o);
  return servers.flatMap(server => { const p = piTool(server, ""); return parseReadTools(JSON.stringify(r.tools.filter(t => t.name.startsWith(p)).map(t => ({ ...t, name: t.name.slice(p.length), server_name: server })))).filter(t => !isWriteShaped(t.name)); });
}
export async function piReads(calls: readonly CliCall[], o: CliOptions = {}): Promise<CliResult[]> {
  refuseWrites(calls);
  return (await piRun([...new Set(calls.map(c => c.server))], calls, o)).results.map(resultOf);
}
