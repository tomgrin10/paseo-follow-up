import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import ts from "typescript-5";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { checkProvenance } from "../server/update-provenance";
import { tempDir, trackPersistence } from "./support/store-temp-dir";

/**
 * A read's time limit covers its answer's body: `fetch` resolves once the headers are in, so a timer cleared then
 * leaves a body that stalls with no limit of ours. Everything here is a local server and invented.
 */
async function stalling(t: TestContext, answer: (path: string) => string | null) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(req.url ?? "");
    res.writeHead(200, { "content-type": "application/json" });
    const body = answer(req.url ?? "");
    if (body === null) res.write("{"); else res.end(body); // null: the headers and one byte, then nothing
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
}
const real = globalThis.fetch;
/** What `image` needs: reading one image asks GitHub's API for nothing. */
const deps = (o: Partial<PrInboxDeps>) => ({
  on: () => true, workspaceOf: async () => null, act: async () => ({ state: "submitted", result: "ok" }),
  repoApi: {}, api: {}, ...o,
}) as unknown as PrInboxDeps;

for (const stalls of ["version", "attestations"]) test(`provenance: a stalled ${stalls} answer ends at the limit and is tried again`, { timeout: 10_000 }, async t => {
  const npm = await stalling(t, path => path === "/att" || stalls === "version" ? null
    : JSON.stringify({ dist: { integrity: "sha512-AAAA", tarball: `${npm.base}/t.tgz`, attestations: { url: `${npm.base}/att` } } }));
  const read = await checkProvenance({ fetch: (url, init) => real(url, init), registry: `${npm.base}/`, name: "acme-plugin", version: "1.2.3", timeoutMs: 200 });
  assert.deepEqual(read, { ok: false, version: "1.2.3", reason: "Couldn't reach npm to check where it came from.", retry: true });
  assert.equal(npm.asked.length, stalls === "version" ? 1 : 2);
});

for (const through of ["a given fetch", "the daemon's own"]) test(`a PR's image whose answer stalls ends at the limit, through ${through}`, { timeout: 10_000 }, async t => {
  const host = await stalling(t, () => null);
  const local = ((_url: string, init?: RequestInit) => real(host.base, init)) as typeof fetch;
  if (through === "the daemon's own") t.mock.method(globalThis, "fetch", local);
  const dir = await tempDir(t, "pr-image-");
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, imageLimitMs: 200, ...(through === "a given fetch" ? { fetchImage: local } : {}) })));
  await assert.rejects(inbox.image("https://private-user-images.githubusercontent.com/a.png"), /GitHub didn't send the image in time/);
  assert.equal(host.asked.length, 1);
  await inbox.close();
});

const BODY = new Set(["json", "text", "arrayBuffer", "blob", "formData", "body"]);
/**
 * Lines where a timed request (a call given a `signal:`) loses its timer before its body is read: a `try` whose
 * `finally` clears a timer and that returns the bare response, or whose response is read after it; or a request with
 * its own `.finally` that clears one. A timer cleared in some other way isn't seen.
 */
export function clearsBeforeBody(source: string): number[] {
  const file = ts.createSourceFile("x.ts", source, ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  const clears = (n: ts.Node) => /\bclearTimeout\(/.test(n.getText(file));
  const bare = (e: ts.Expression): ts.Expression => ts.isAwaitExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e) ? bare(e.expression) : e;
  const timed = (e: ts.Expression | undefined): boolean => {
    if (!e) return false;
    const call = bare(e);
    return ts.isCallExpression(call) && call.arguments.some(a => ts.isObjectLiteralExpression(a) && a.properties.some(p => p.name?.getText(file) === "signal"));
  };
  const hit = (n: ts.Node) => lines.push(file.getLineAndCharacterOfPosition(n.getStart(file)).line + 1);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "finally" && timed(node.expression.expression) && node.arguments.some(clears)) hit(node);
    if (ts.isTryStatement(node) && node.finallyBlock && clears(node.finallyBlock)) {
      const names = new Set<string>();
      const inside = (n: ts.Node): void => {
        if (ts.isReturnStatement(n) && timed(n.expression)) hit(n);
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && timed(n.right)) names.add(n.left.text);
        ts.forEachChild(n, inside);
      };
      inside(node.tryBlock);
      // The function around it: the same name read after the `try` is that response.
      let scope: ts.Node = node;
      while (scope.parent && !ts.isFunctionLike(scope)) scope = scope.parent;
      const after = (n: ts.Node): void => {
        if (n.getStart(file) >= node.end && ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && names.has(n.expression.text) && BODY.has(n.name.text)) hit(n);
        ts.forEachChild(n, after);
      };
      if (names.size) after(scope);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
}

test("the guard sees each shape of the bug, and none in a read inside its limit", () => {
  const f = (body: string) => `async function f() { const timer = setTimeout(stop, 9); ${body} }`;
  for (const bad of [
    "try { return await fetch(u, { signal: a.signal }); } finally { clearTimeout(timer); }",
    "let r: Response; try { r = await fetch(u, { method: 'POST', signal }); } finally { clearTimeout(timer); } return await r.json();",
    "const r = await fetch(u, { signal }).finally(() => clearTimeout(timer)); return r.text();",
  ]) assert.equal(clearsBeforeBody(f(bad)).length, 1, bad);
  for (const good of [
    "try { const r = await fetch(u, { signal }); return await r.json(); } finally { clearTimeout(timer); }",
    "let r: Response, body: string; try { r = await fetch(u, { signal }); body = await r.text(); } finally { clearTimeout(timer); } return r.ok ? body : null;",
    "try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }",
  ]) assert.deepEqual(clearsBeforeBody(f(good)), [], good);
});

/** The Slack and Telegram lines' own calls, fixed on fix/slack-voice-stability: drop both names once it is on main. */
const FIXED_ELSEWHERE = new Set(["server/slack-api.ts", "server/telegram-api.ts"]);

test("no server file clears a request's timer before it reads the body", () => {
  const files = [...(readdirSync("server", { recursive: true }) as string[]).filter(f => f.endsWith(".ts")).map(f => `server/${f}`), "index.server.ts"];
  const found = files.filter(f => !FIXED_ELSEWHERE.has(f)).flatMap(f => {
    const source = readFileSync(f, "utf8");
    return source.includes("clearTimeout(") && source.includes("signal") ? clearsBeforeBody(source).map(line => `${f}:${line}`) : [];
  });
  assert.deepEqual(found, [], "read the body inside the try whose finally clears the timer");
});
