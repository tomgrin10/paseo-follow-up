import { randomBytes } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { endpointProblem, type EndpointKeyAnswer, type EndpointKeyInput } from "../shared/http-mcp";
import { writeFileAtomic } from "./atomic-write";
import { EndpointRefused, HttpMcpHost, type HttpFetch } from "./http-mcp";
import { endpointReason } from "./source-tools";

/** What is wrong with a pasted key, in plain words and never the text. */
export const keyText = {
  none: "Paste the key itself: one line, nothing around it.",
  refused: "The endpoint refused this key. Check that you copied all of it, and that it belongs to this address.",
  again: "This key was saved for another address. Paste it again to use it with this one.",
} as const;
/** The header most endpoints take besides Authorization: tried at the same address when that one is refused. */
const OTHER_HEADER = "X-API-Key";

/** The key out of what was pasted: spaces around it and the "Bearer " a page may show before it dropped; null when it can't be one. */
export function keyIn(text: string): string | null {
  const key = text.trim().replace(/^(?:authorization:\s*)?bearer\s+/i, "");
  return key && /^[\x21-\x7e]+$/.test(key) ? key : null;
}

/**
 * The MCP endpoint's key as pasted into Settings' masked box (invariant 930: straight to the worker, no agent reaches
 * the call): checked with the endpoint before anything is kept, then held in Follow-up's own file, mode 0600, like a
 * key file the developer made. Each key gets a file of its own name, so a session opened with the old one is never used
 * for the new one (server/http-mcp.ts keys a session by its setting). Only files in this folder are ever deleted.
 */
export class EndpointKeys {
  constructor(private directory: string, private fetcher?: HttpFetch, private timeoutMs?: number) {}

  /** Whether a setting's key file is one of ours. */
  mine(path: string | null | undefined): boolean { return !!path && dirname(path) === this.directory; }

  /** Asks the endpoint with the key; the header that worked comes back. Nothing is written. */
  async check(input: EndpointKeyInput): Promise<{ answer: EndpointKeyAnswer; key?: string; header?: string }> {
    const wrong = (problem: string, retry = false) => ({ answer: { ok: false, retry, problem } });
    const key = keyIn(input.key);
    if (!key) return wrong(keyText.none);
    const problem = endpointProblem(input);
    if (problem) return wrong(problem, true);
    for (const header of [input.header, ...(input.header.toLowerCase() === "authorization" ? [OTHER_HEADER] : [])]) {
      const host = new HttpMcpHost(async () => ({ url: input.url, keyFile: "/pasted", header }), this.fetcher, this.timeoutMs, async () => key);
      try { await host.tools(); return { answer: { ok: true, retry: false, problem: null }, key, header }; }
      catch (e) { if (!(e instanceof EndpointRefused)) return wrong(`${endpointReason(e)}.`, true); }
    }
    return wrong(keyText.refused);
  }

  async keep(key: string): Promise<string> {
    const path = join(this.directory, `key-${randomBytes(6).toString("hex")}`);
    await writeFileAtomic(path, `${key}\n`, { mode: 0o600, mkdir: true });
    return path;
  }

  /** Deletes our own keys no setting uses any more. */
  async sweep(used: string | null | undefined): Promise<void> {
    for (const name of await readdir(this.directory).catch(() => [] as string[])) if (name.startsWith("key-") && join(this.directory, name) !== used) await rm(join(this.directory, name), { force: true });
  }
}
