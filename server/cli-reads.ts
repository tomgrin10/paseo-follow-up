import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseReadTools, type ReadTool } from "../shared/brief-sources";
import { isWriteShaped } from "../shared/source-hosts";

/**
 * Reads made by the developer's own agent CLI with no model (a-read-needs-no-model, docs/morning-brief.md#sources).
 * Codex is already connected and signed in to its MCP servers, and `codex app-server` lists their tools
 * (`mcpServerStatus/list`) and makes one tool call (`mcpServer/tool/call`) itself. No turn starts, so no model runs.
 *
 * The sign-in stays inside Codex: Follow-up never reads its tokens. What may be called is decided here, in code: a
 * write-shaped name is refused before Codex is started. The developer's hooks and other servers are off for the run, so
 * a read never looks like a session of theirs. Each call has its own time, so one that hangs costs only itself.
 */
export type CliCall = { server: string; tool: string; args: Record<string, unknown>; timeoutMs?: number };
export type CliResult = { ok: true; text: string } | { ok: false; error: string };
/** A CLI's tools, and why each server that gave none didn't: one that never started isn't one with nothing to read. */
export type CliTools = { tools: ReadTool[]; errors: Record<string, string> };
/** A server the CLI lists: `http` when it is reached by address, else a command. */
export type CliServer = { name: string; http?: boolean };
/** This CLI can't make a call itself (too old): the row says to update it. */
export class NoDirectReads extends Error {}

const TIMEOUT_MS = 60_000;
/** What a run may add to its slowest call: the CLI starting, then its servers connecting. */
const START_MS = 15_000;
/** How long a CLI told to stop gets to end its servers itself, before its group is killed. */
const STOP_MS = 5_000;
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

const late = (ms: number) => `It didn't answer within ${Math.round(ms / SECOND)} s.`;
/** `p`'s result, or an error once `ms` has passed, which says `said` when `ms` is only what was left of it. */
async function within<T>(p: Promise<T>, ms: number, said = ms): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([p, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(late(said))), ms); })]); } finally { clearTimeout(timer); }
}
/**
 * Ends a child: its input is closed, so it ends its own servers (each in a process group of its own, which killing the
 * child would leave running), then its group is killed if it's still there. The caller has its result already.
 */
async function stop(child: ChildProcess, cwd: string, ended: Promise<unknown>): Promise<void> {
  child.stdin?.end();
  await within(ended, STOP_MS).catch(() => undefined);
  if (child.pid && child.exitCode === null && child.signalCode === null) try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
  await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
}

/** One child speaking JSON lines, from an empty folder of its own; stopped when `use` ends. */
async function lines<T>(command: string, args: (cwd: string) => string[] | Promise<string[]>, env: NodeJS.ProcessEnv, timeoutMs: number,
  use: (io: { send(m: unknown): void; onLine(cb: (m: Record<string, unknown>) => void): void; cwd: string; ended: Promise<string> }) => Promise<T>): Promise<T> {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "follow-up-read-")));
  let child: ChildProcess | null = null; let timer: ReturnType<typeof setTimeout> | null = null; let closed: Promise<unknown> = Promise.resolve();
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
    closed = Promise.race([ended, new Promise(r => p.on("error", r))]);
    return await Promise.race([use({ send: m => { p.stdin!.write(JSON.stringify(m) + "\n"); }, onLine: cb => { cbs.push(cb); }, cwd, ended }), failed]);
  } finally {
    if (timer) clearTimeout(timer);
    if (child) void stop(child, cwd, closed);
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
/**
 * The planned calls, each on its own server and in its own time. `others`: Codex's servers, off for this run unless read.
 * `onResult` has each call's result as soon as it's there: a slower call, or the run failing later, never costs it.
 */
export async function codexReads(calls: readonly CliCall[], o: { command?: string; env?: NodeJS.ProcessEnv; others?: readonly CliServer[]; startMs?: number; onResult?: (call: number, result: CliResult) => void } = {}): Promise<CliResult[]> {
  refuseWrites(calls);
  const startMs = o.startMs ?? START_MS;
  const time = (c: CliCall) => (c.timeoutMs ?? TIMEOUT_MS) + startMs;
  return codexSession({ ...o, timeoutMs: Math.max(...calls.map(time)) + startMs }, async (rpc, cwd) => {
    // A thread is what Codex hangs its connections on; no turn is ever started in it, so no model runs.
    const start = async (config: object) => await rpc("thread/start", { ephemeral: true, cwd, sandbox: "read-only", approvalPolicy: "never", config }) as { thread?: { id?: string } };
    const off = switchedOff((o.others ?? []).filter(s => !calls.some(c => c.server === s.name)));
    // A Codex that refuses to switch them off still reads: its other servers then start too, for this run.
    const t = await start(off).catch(e => { if (e instanceof NoDirectReads || !Object.keys(off).length) throw e; return start({}); });
    const threadId = t?.thread?.id;
    if (!threadId) throw new Error("Codex started no session to read through.");
    return Promise.all(calls.map((c, i) => within(rpc("mcpServer/tool/call", { threadId, server: c.server, tool: c.tool, arguments: c.args }), time(c)).then(resultOf, (e: Error): CliResult => { if (e instanceof NoDirectReads) throw e; return { ok: false, error: firstLine(e.message) }; }).then(r => { o.onResult?.(i, r); return r; })));
  });
}
