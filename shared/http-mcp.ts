import { z } from "zod";
import { lazySchema } from "./lazy-schema";

/**
 * The MCP endpoint setting (server/http-mcp.ts): one Streamable HTTP MCP endpoint Follow-up reads its sources from,
 * tried before every other host. `keyFile` is a path to a file holding the key, never the key itself; `header` is
 * the header the key goes in (`Authorization` sends `Bearer <key>`, any other header the key as it is).
 */
export const mcpEndpointSchema = lazySchema(() => z.strictObject({
  url: z.string().trim().min(1).max(500),
  keyFile: z.string().trim().min(1).max(500),
  header: z.string().trim().min(1).max(64).default("Authorization"),
}));
export type McpEndpoint = z.infer<typeof mcpEndpointSchema>;

/** A key from Settings' masked box and where it goes: the worker checks it there, then keeps it in its own file. */
export const endpointKeyInputSchema = lazySchema(() => z.strictObject({ url: z.string().trim().max(500), key: z.string().max(16_000), header: z.string().trim().min(1).max(64) }));
export type EndpointKeyInput = { url: string; key: string; header: string };
/** What became of it, in plain words and never the key. `retry`: the same key may work on another try. */
export type EndpointKeyAnswer = { ok: boolean; retry: boolean; problem: string | null };
export const endpointKeyAnswerSchema = lazySchema(() => z.object({ ok: z.boolean(), retry: z.boolean(), problem: z.string().nullable() }));

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Why an endpoint can't be used, or null. http:// only on this machine (the key would cross the network in clear). */
export function mcpEndpointProblem(e: McpEndpoint): string | null {
  return endpointProblem(e) ?? (e.keyFile.startsWith("/") ? null : "The key file must be an absolute path.");
}
/** The same for the address and the header alone. */
export function endpointProblem(e: { url: string; header: string }): string | null {
  let u: URL;
  try { u = new URL(e.url); } catch { return "The endpoint isn't a URL."; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "The endpoint must be an http or https URL.";
  if (u.protocol === "http:" && !LOOPBACK.has(u.hostname)) return "An http:// endpoint must be on this machine (127.0.0.1 or localhost); use https:// for another host.";
  if (u.username || u.password) return "Leave the key out of the URL.";
  if (!/^[A-Za-z0-9-]+$/.test(e.header)) return "The header name may hold only letters, digits and dashes.";
  return null;
}
