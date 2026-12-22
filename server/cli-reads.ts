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
 * write-shaped name is refused before Codex is started. Only the servers being read start, and the developer's hooks
 * are off for the run, so a read never looks like a session of theirs.
 */
export type CliCall = { server: string; tool: string; args: Record<string, unknown> };
export type CliResult = { ok: true; text: string } | { ok: false; error: string };
/** This CLI can't make a call itself (too old): the row says to update it. */
export class NoDirectReads extends Error {}

const TIMEOUT_MS = 60_000;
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
  use: (io: { send(m: unknown): void; onLine(cb: (m: Record<string, unknown>) => void): void; cwd: string; ended: Promise<string> }) => Promise<T>): Promise<T> {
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
    return await Promise.race([use({ send: m => { p.stdin!.write(JSON.stringify(m) + "\n"); }, onLine: cb => { cbs.push(cb); }, cwd, ended }), failed]);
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
/** The planned calls, each on its own server. `others`: Codex's other servers, kept from starting for this read. */
export async function codexReads(calls: readonly CliCall[], o: { command?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; others?: readonly string[] } = {}): Promise<CliResult[]> {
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
