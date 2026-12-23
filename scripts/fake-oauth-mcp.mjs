// A stand-in for a tracker's own MCP server with OAuth, for the connect-mcp-proxy scene: it registers clients by itself
// (RFC 7591), asks for consent on a page, gives a token for a code with PKCE, and serves two read tools behind the token.
// It also serves Paseo's plugin list for the scene, so MCP Proxy is listed with or without what Follow-up needs. Every
// name and issue is invented; nothing leaves 127.0.0.1. The consent page's address is `signIn` (https, as a real one is):
// the scene routes it here from the browser.
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";

export const SIGN_IN = "https://signin.acme.example";
const TOOLS = [
  { name: "list_issues", description: "List issues", inputSchema: { type: "object", properties: Object.fromEntries(["assignee", "state", "orderBy", "cursor", "query"].map(k => [k, { type: "string" }]).concat([["limit", { type: "integer" }]])) }, annotations: { readOnlyHint: true } },
  { name: "get_issue", description: "Get an issue", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, annotations: { readOnlyHint: true } },
];

export async function fakeOauthMcp({ issues = 23 } = {}) {
  const clients = new Map(), codes = new Map(), tokens = new Set(); const log = [];
  /** `refuseEmbedded`: the consent page turns an embedded browser away, as some providers do. `listed`: what Paseo's list has. */
  const world = { refuseEmbedded: false, listed: "old" };
  const body = req => new Promise(resolve => { let s = ""; req.on("data", d => s += d); req.on("end", () => resolve(s)); });
  const page = (res, title, html, status = 200) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8" }); res.end(`<!doctype html><title>${title}</title><body style="font:16px system-ui;display:grid;place-items:center;height:90vh"><main><h1 style="font-size:20px">${title}</h1>${html}</main>`); };
  const json = (res, value, status = 200, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(value)); };
  let base = "";
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, base); const at = url.pathname;
    log.push(`${req.method} ${at}`);
    if (at.startsWith("/plugin-list/")) {
      if (at.endsWith("/paseo-plugin.json")) return json(res, { id: "paseo-mcp-proxy", ...(world.listed === "none" ? {} : { build: [["npm", "ci"]] }) });
      if (at.endsWith("/shared/contracts.ts")) { res.writeHead(200, { "content-type": "text/plain" }); return res.end(world.listed === "new" ? 'defineRpc({ name: "mcp-proxy.endpoint" })' : 'defineRpc({ name: "mcp-proxy.read" })'); }
      return json(res, { artifact: { kind: "git", remote: "https://github.com/example/tools.git", commit: "a".repeat(40) } });
    }
    if (at.startsWith("/.well-known/oauth-protected-resource")) return json(res, { resource: `${base}/mcp`, authorization_servers: [base] });
    if (at.startsWith("/.well-known/oauth-authorization-server")) return json(res, { issuer: base, authorization_endpoint: `${SIGN_IN}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
    if (at === "/register") { const c = JSON.parse(await body(req)); const id = randomUUID(); clients.set(id, c); return json(res, { ...c, client_id: id }, 201); }
    if (at === "/authorize") {
      const q = url.searchParams, client = clients.get(q.get("client_id"));
      if (!client?.redirect_uris.includes(q.get("redirect_uri")) || q.get("code_challenge_method") !== "S256") return page(res, "Unknown app", "", 400);
      if (world.refuseEmbedded && /Electron/i.test(req.headers["user-agent"] ?? "")) return page(res, "This browser can't be used to sign in", "<p>Open this page in Chrome, Safari or Firefox.</p>", 403);
      const code = randomUUID(); codes.set(code, { challenge: q.get("code_challenge"), client: q.get("client_id"), redirect: q.get("redirect_uri") });
      const back = new URL(q.get("redirect_uri")); back.searchParams.set("code", code); if (q.get("state")) back.searchParams.set("state", q.get("state"));
      return page(res, "Acme Tracker", `<p>${client.client_name} wants to read your issues.</p><a id="allow" href="${back.href.replace(/&/g, "&amp;")}">Allow</a>`);
    }
    if (at === "/token") {
      const q = new URLSearchParams(await body(req)); const c = codes.get(q.get("code")); codes.delete(q.get("code"));
      if (!c || createHash("sha256").update(q.get("code_verifier") ?? "").digest("base64url") !== c.challenge || q.get("redirect_uri") !== c.redirect || q.get("client_id") !== c.client) return json(res, { error: "invalid_grant" }, 400);
      const token = randomUUID(); tokens.add(token); return json(res, { access_token: token, token_type: "Bearer", expires_in: 86_400 });
    }
    if (at === "/mcp") {
      if (!tokens.has(/^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1])) return json(res, { error: "unauthorized" }, 401, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
      if (req.method !== "POST") { res.writeHead(405); return res.end(); }
      const m = JSON.parse(await body(req)); const reply = result => json(res, { jsonrpc: "2.0", id: m.id, result });
      if (m.id === undefined) { res.writeHead(202); return res.end(); }
      if (m.method === "initialize") return reply({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "acme-tracker", version: "1.0.0" } });
      if (m.method === "tools/list") return reply({ tools: TOOLS });
      if (m.method === "tools/call") { log.push(`call ${m.params.name}`); return reply({ content: [{ type: "text", text: JSON.stringify({ issues: Array.from({ length: issues }, (_, i) => ({ id: `ACME-${i + 1}`, title: `Example item ${i + 1}`, url: `https://tracker.acme.example/ACME-${i + 1}`, status: "Todo", statusType: "unstarted" })), hasNextPage: false }) }] }); }
      if (m.method === "ping") return reply({});
      return json(res, { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } });
    }
    res.writeHead(404); res.end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, mcp: `${base}/mcp`, list: `${base}/plugin-list`, world, log,
    close: () => { server.closeAllConnections?.(); server.close(); },
  };
}
