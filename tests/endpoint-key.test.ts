// The MCP endpoint's key from Settings' masked box (docs/morning-brief.md#the-mcp-endpoint): checked at its address,
// kept in Follow-up's own file. A loopback endpoint stands in; every server, tool and key is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { chmod, link, mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { BriefSources } from "../server/brief-sources";
import { EndpointKeys, keyIn, keyText } from "../server/endpoint-key";
import { HttpMcpHost } from "../server/http-mcp";
import { MorningBriefStore } from "../server/morning-brief";
import { SourceDirectory } from "../server/source-tools";
import { endpointKeyAnswerSchema } from "../shared/http-mcp";
import { pasted } from "../client/in-turn";
import { ONE_HOST_RPCS } from "../shared/assistant-host";
import { tempDir, testStore } from "./support/store-temp-dir";

type T = { after(fn: () => unknown): void };
const KEY = "acme-test-key-0000-invented", NEXT = "acme-test-key-1111-invented", WRONG = "acme-wrong-key-q7q7q7q7";

/** An endpoint that takes these keys in this header, and echoes a refused one in its body. */
async function endpoint(t: T, header: "authorization" | "x-api-key" = "x-api-key", keys = [KEY, NEXT]) {
  const seen: IncomingMessage["headers"][] = [];
  const server = createServer((req, res) => {
    let raw = ""; req.on("data", c => { raw += c; });
    req.on("end", () => {
      seen.push(req.headers);
      const given = String(req.headers[header] ?? "").replace(/^Bearer /, "");
      if (!keys.includes(given)) { res.writeHead(401).end(`no such key ${given}`); return; }
      const msg = JSON.parse(raw) as { id?: number; method: string };
      if (msg.id === undefined) { res.writeHead(202).end(); return; }
      const result = msg.method === "tools/list" ? { tools: [{ name: "acme-tracker__list_issues", description: "List issues.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } }] } : { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "acme", version: "0" } };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const close = () => new Promise<void>(r => { server.closeAllConnections(); server.close(() => r()); });
  t.after(close);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, seen, keys, close };
}

async function rig(t: T) {
  let sources: BriefSources | null = null;
  t.after(() => sources?.settled()); // before tempDir's own: hooks run in order, and a save must end before its folder goes
  const root = await tempDir(t as never, "endpoint-key-"), folder = join(root, "mcp-endpoint");
  const store = testStore(MorningBriefStore, root);
  const tools = new SourceDirectory(async () => { throw Object.assign(new Error("spawn mcpproxy ENOENT"), { code: "ENOENT" }); });
  tools.useHttp(new HttpMcpHost(async () => (await store.read()).sources.endpoint));
  sources = new BriefSources({ store, tools, deviceZone: () => "UTC", keys: new EndpointKeys(folder), ranker: async () => ({ lastRunAt: null, health: {}, errors: {} }), sweep: async () => null, githubAccounts: async () => ["alice"], probe: async () => {} });
  const files = () => readdir(folder).catch(() => [] as string[]);
  const setting = async () => (await store.read()).sources.endpoint;
  return { root, folder, store, sources, files, setting };
}

test("endpoint key: a pasted key that works is kept 0600 in our own file and reads go through it; no answer, view or setting carries it", async t => {
  const e = await endpoint(t), r = await rig(t);
  const { answer, view } = await r.sources.setKey({ url: e.url, key: `  ${KEY}\n`, header: "X-API-Key" });
  assert.deepEqual(endpointKeyAnswerSchema.parse(answer), { ok: true, retry: false, problem: null });
  await r.sources.settled();
  const kept = (await r.setting())!;
  assert.equal((await readFile(kept.keyFile, "utf8")).trim(), KEY);
  assert.equal((await stat(kept.keyFile)).mode & 0o777, 0o600);
  const later = await r.sources.view(); await r.sources.settled();
  assert.deepEqual([later.hosts!.served, later.hosts!.ownKey, later.hosts!.endpointError], ["http", true, null]);
  assert.ok(!JSON.stringify([answer, view, later, await r.store.read()]).includes(KEY));
});

test("endpoint key: a refused key keeps nothing, says so without it, and leaves a working one alone", async t => {
  const e = await endpoint(t), r = await rig(t);
  const refused = await r.sources.setKey({ url: e.url, key: WRONG, header: "Authorization" });
  assert.deepEqual(refused.answer, { ok: false, retry: false, problem: keyText.refused });
  assert.deepEqual([await r.setting(), await r.files()], [null, []]);
  await r.sources.setKey({ url: e.url, key: KEY, header: "X-API-Key" });
  const before = await r.setting();
  assert.equal((await r.sources.setKey({ url: e.url, key: WRONG, header: "X-API-Key" })).answer.ok, false);
  assert.deepEqual(await r.setting(), before);
  assert.equal((await r.files()).length, 1);
});

test("endpoint key: what can't be sent never leaves this computer, and nothing answering can be tried again", async t => {
  const e = await endpoint(t), r = await rig(t);
  const say = async (url: string, key: string) => { const { answer } = await r.sources.setKey({ url, key, header: "Authorization" }); assert.ok(!JSON.stringify(answer).includes("q7q7")); return answer; };
  assert.equal((await say(e.url, `two\n${WRONG}`)).problem, keyText.none);
  assert.match((await say("http://mcp.example.com/mcp", WRONG)).problem!, /this machine/);
  assert.equal((await say("not an address", WRONG)).retry, true, "the address is what to fix: the key stays in its box");
  assert.equal(e.seen.length, 0, "none of those was sent");
  await e.close();
  const down = await say(e.url, WRONG);
  assert.equal(down.retry, true);
  assert.match(down.problem!, /^Nothing answered at the endpoint \(ECONNREFUSED\)\.$/);
  assert.deepEqual([await r.setting(), await r.files()], [null, []]);
});

test("endpoint key: Authorization refused, the same address is asked with X-API-Key, and the header that worked is saved", async t => {
  const e = await endpoint(t, "x-api-key"), r = await rig(t);
  assert.equal((await r.sources.setKey({ url: e.url, key: `Bearer ${KEY}`, header: "Authorization" })).answer.ok, true);
  assert.equal((await r.setting())!.header, "X-API-Key");
  const b = await endpoint(t, "authorization"), s = await rig(t);
  assert.equal((await s.sources.setKey({ url: b.url, key: KEY, header: "Authorization" })).answer.ok, true);
  assert.equal((await s.setting())!.header, "Authorization");
  assert.equal(keyIn(" authorization: Bearer abc "), "abc");
});

test("endpoint key: a new key is used at once and the old file goes; Stop deletes ours and never a key file of the developer's own", async t => {
  const e = await endpoint(t), r = await rig(t);
  await r.sources.setKey({ url: e.url, key: KEY, header: "X-API-Key" }); await r.sources.settled();
  const first = (await r.setting())!.keyFile;
  await r.sources.setKey({ url: e.url, key: NEXT, header: "X-API-Key" });
  e.seen.length = 0;
  await r.sources.settled(); await r.sources.set({ check: true }); await r.sources.settled();
  assert.ok(e.seen.length > 0 && e.seen.every(h => h["x-api-key"] === NEXT), "no request with the old key after the new one is saved");
  assert.notEqual((await r.setting())!.keyFile, first);
  assert.equal((await r.files()).length, 1);
  const theirs = join(r.root, "my-key"); await writeFile(theirs, `${KEY}\n`); await chmod(theirs, 0o600);
  await r.sources.set({ endpoint: { url: e.url, keyFile: theirs, header: "X-API-Key" } }); await r.sources.settled();
  assert.deepEqual([await r.files(), (await r.sources.view()).hosts!.ownKey], [[], false]);
  await r.sources.setKey({ url: e.url, key: KEY, header: "X-API-Key" });
  await r.sources.set({ endpoint: null }); await r.sources.settled();
  assert.deepEqual([await r.files(), await r.setting()], [[], null]);
  assert.equal((await readFile(theirs, "utf8")).trim(), KEY);
});

test("endpoint key: two pastes at once end with one key, the one the setting names", async t => {
  const e = await endpoint(t), r = await rig(t);
  await Promise.all([KEY, NEXT].map(key => r.sources.setKey({ url: e.url, key, header: "X-API-Key" })));
  await r.sources.settled();
  assert.deepEqual((await r.files()).map(f => join(r.folder, f)), [(await r.setting())!.keyFile]);
});

test("endpoint key: a pasted key goes only to the address it was pasted for, whoever changes it", async t => {
  const e = await endpoint(t), other = await endpoint(t), r = await rig(t);
  await r.sources.setKey({ url: e.url, key: KEY, header: "X-API-Key" }); await r.sources.settled();
  const now = (await r.setting())!;
  await assert.rejects(r.sources.set({ endpoint: { ...now, url: other.url } }), new RegExp(keyText.again.slice(0, 30)));
  await r.sources.settled();
  assert.equal(other.seen.length, 0);
  assert.deepEqual(await r.setting(), now);
  await r.sources.set({ endpoint: { ...now, header: "x-api-key" } }); // the header may change
  assert.equal((await r.setting())!.header, "x-api-key");
});

test("endpoint key: the saved key's file is known by the file, however its path is written: never sent elsewhere, never swept while in use", async t => {
  const e = await endpoint(t), other = await endpoint(t), r = await rig(t);
  await r.sources.setKey({ url: e.url, key: KEY, header: "X-API-Key" }); await r.sources.settled();
  const now = (await r.setting())!, name = basename(now.keyFile);
  await mkdir(join(r.root, "x")); await symlink(r.folder, join(r.root, "linked-folder")); await symlink(now.keyFile, join(r.root, "linked-key")); await link(now.keyFile, join(r.root, "hard-link"));
  const spellings = [`${r.folder}/./${name}`, `${r.root}/x/../${basename(r.folder)}/${name}`, `${r.root}//${basename(r.folder)}/${name}`, `${r.root}/linked-folder/${name}`, `${r.root}/linked-key`, `${r.root}/hard-link`];
  for (const keyFile of spellings) {
    await assert.rejects(r.sources.set({ endpoint: { ...now, url: other.url, keyFile } }), new RegExp(keyText.again.slice(0, 30)), keyFile);
    await r.sources.settled();
    assert.deepEqual([other.seen.length, await r.setting(), await r.files()], [0, now, [name]], keyFile);
    // The same key at its own address is no change: kept under its own name, and the sweep leaves the file.
    await r.sources.set({ endpoint: { ...now, keyFile } }); await r.sources.settled();
    assert.deepEqual([await r.setting(), await r.files(), (await r.sources.view()).hosts!.ownKey], [now, [name], true], keyFile);
  }
});

test("endpoint key: only a paste is checked by itself; a key typed by hand waits for Enter or Save", () => {
  assert.equal(pasted("", KEY), true);
  assert.equal(pasted(WRONG, NEXT), true, "pasted over another one");
  assert.equal(pasted("", `Bearer ${KEY}`), true);
  let typed = "";
  for (const letter of KEY) { assert.equal(pasted(typed, typed + letter), false); typed += letter; }
  assert.equal(pasted(KEY, KEY.slice(0, -1)), false, "a letter taken out");
  assert.equal(pasted(KEY, ""), false);
});

test("endpoint key: the box is masked, emptied with the answer and sent with a plain call; an address change alone sends nothing", async () => {
  const src = await readFile(join(import.meta.dirname, "..", "client", "mcp-endpoint.tsx"), "utf8");
  assert.match(src, /await send\(\{ url: now\.url\.trim\(\), key: now\.key,/);
  assert.equal([...src.matchAll(/endpointKeyRpc/g)].length, 2, "the import and its one use");
  assert.doesNotMatch(src, /useMutation|useOptimisticSetting/, "React Query would keep the key");
  assert.match(src, /if \(!answer\.retry\) hold\(""\);/);
  assert.match(src, /secureTextEntry/);
  assert.equal([...src.matchAll(/turns\.later\(/g)].length, 1, "only the key's own box starts a check by itself");
  assert.match(src, /turns\.later\("key", pasted\(key, v\) && !!url\.trim\(\)\)/, "and only for a paste");
  assert.match(await readFile(join(import.meta.dirname, "..", "server", "agent-parity.ts"), "utf8"), /"follow\.endpoint-key": \{ exempt: /, "no agent tool takes a pasted key");
  assert.ok(ONE_HOST_RPCS.has("follow.endpoint-key"), "it goes to the host whose sources it is for");
});
