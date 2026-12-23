// daemon-clients-reach-every-listener: every Follow-up daemon client (the worker, the standalone bridge, the update
// watchdog) reaches Paseo however its daemon listens (host:port, IPv6, a socket path, a listener list), and a failed
// connection says why. Each case starts a real WebSocket server on the listener and a real DaemonClient against it;
// the client's hello reaching the server's /ws is the proof.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { rm, fileTempDir } from "./support/store-temp-dir";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { execFile, spawn, spawnSync } from "node:child_process";
import { hookEnv } from "./support/hook-env";
import { bundleClientOptions } from "./support/daemon-client-options";
import { until } from "./support/until";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { daemonFailure, daemonSocketFactory, daemonSocketPath, daemonUrl, daemonAuth, daemonAccess, daemonPasswords, localCredentialFor, ownerEndpointFor } from "../server/daemon-url.mjs";
import { mcpSource } from "../server/mcp-source";
import { REOPEN_GAP_MS, sharedDaemon, type Daemon } from "../server/daemon";

const run = promisify(execFile);
// `ws` as production finds it: beside Paseo's client, not a dependency of Follow-up's own.
const ws = createRequire(resolve("node_modules/@getpaseo/client/package.json"))("ws") as { WebSocket: new (...args: any[]) => unknown; WebSocketServer: new (o: { server: Server }) => any };
const { WebSocketServer, WebSocket: WsWebSocket } = ws;
// A socket path must stay under ~104 bytes, so the fixtures live in a short directory of their own (not tempDir's
// tmpdir), removed through the helper's rm (invariant 39).
const scratch = async () => fileTempDir("fu-sock-", "/tmp");
/** A hang guard, not a promise: how long a client may take to start and reach the daemon on a busy machine. */
const REACH_MS = 60_000;
/** The worker's and the watchdog's client options, bundled once for this file's child processes. */
const serverCode = await bundleClientOptions();
/** One client in a child process of its own: `options` is the expression that makes its options, from serverCode's exports. */
const runClient = (env: NodeJS.ProcessEnv, options: string) => run(process.execPath, ["--input-type=module", "-e", `
  import { workerClientOptions, socketModule, daemonOptions, paseoHome, jobClientOptions } from ${JSON.stringify(serverCode)};
  import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
  const client = new DaemonClient({ ...${options}, connectTimeoutMs: ${REACH_MS} });
  await client.connect().catch(() => undefined); await client.close().catch(() => undefined);`], { env, cwd: resolve(".") });

/** `bind` listens and answers the port it got: TCP asks for port 0 and reads the kernel's pick back (invariant 950). */
type Listener = { listen: (port: number, dir: string) => string; bind: (server: Server, dir: string) => Promise<number> };
const tcp = (host: string): Listener["bind"] => server => new Promise((ok, fail) => { server.once("error", fail); server.listen(0, host, () => ok((server.address() as { port: number }).port)); });
const unix: Listener["bind"] = (server, dir) => new Promise((ok, fail) => { server.once("error", fail); server.listen(join(dir, "acme,daemon.sock"), () => ok(0)); });
const LISTENERS: Record<string, Listener> = {
  "host:port": { listen: port => `127.0.0.1:${port}`, bind: tcp("127.0.0.1") },
  "port only": { listen: port => String(port), bind: tcp("127.0.0.1") },
  "IPv6": { listen: port => `[::1]:${port}`, bind: tcp("::1") },
  "a listener list": { listen: port => ` 127.0.0.1:${port} , 100.64.0.1:${port}`, bind: tcp("127.0.0.1") },
  "a socket path": { listen: (_port, dir) => join(dir, "acme,daemon.sock"), bind: unix },
  "a unix:// socket": { listen: (_port, dir) => `unix://${join(dir, "acme,daemon.sock")}`, bind: unix },
};

/**
 * A stand-in daemon on the listener: `helloOf` resolves with the path and first message of the first client that reaches
 * it, and fails as soon as that client's process ends without having done so.
 */
async function daemonOn(listener: Listener, dir: string) {
  const server = createServer();
  const wss = new WebSocketServer({ server });
  const port = await listener.bind(server, dir);
  // Bounded: a client that never arrives fails the test instead of hanging it.
  let timer: NodeJS.Timeout | undefined;
  const reached = new Promise<{ path: string; first: string }>((ok, fail) => {
    timer = setTimeout(() => fail(new Error(`no client reached the daemon on ${listener.listen(port, dir)} within ${REACH_MS} ms`)), REACH_MS);
    wss.on("connection", (socket: any, request: { url?: string }) => socket.once("message", (data: unknown) => { clearTimeout(timer); ok({ path: request.url ?? "", first: String(data) }); }));
  });
  void reached.catch(() => undefined);
  const close = async () => { clearTimeout(timer); for (const c of wss.clients) c.terminate(); await new Promise(ok => wss.close(() => ok(null))); await new Promise(ok => server.close(() => ok(null))); };
  const helloOf = (child: Promise<unknown>) => Promise.race([reached, child.then(() => "", e => `: ${e instanceof Error ? e.message : e}`).then(async why => {
    // A process that said hello and ended is read to its end first: its message comes before its socket's close.
    await until(() => wss.clients.size === 0, "the ended client's sockets to close");
    throw new Error(`the client ended without reaching the daemon on ${listener.listen(port, dir)}${why}`);
  })]);
  return { listen: listener.listen(port, dir), reached, helloOf, close };
}
const ipv6 = await new Promise<boolean>(ok => { const s = createServer(); s.once("error", () => ok(false)); s.listen(0, "::1", () => s.close(() => ok(true))); });

test("daemon-clients: Node's built-in WebSocket can't open a socket address, so no client may rely on it", () => {
  assert.throws(() => new WebSocket("ws+unix:///tmp/acme.sock:/ws"), /ws: or wss:/);
});

test("daemon-clients: socket paths come out of the address as Paseo's CLI reads them", () => {
  assert.equal(daemonSocketPath("ws://127.0.0.1:6767/ws"), null);
  assert.equal(daemonSocketPath("ws+unix:///tmp/acme,daemon.sock:/ws"), "/tmp/acme,daemon.sock");
  assert.equal(daemonSocketPath("ws+unix://~/acme.sock:/ws", "/home/user"), "/home/user/acme.sock");
  assert.equal(daemonSocketPath(String.raw`ws+unix://\\.\pipe\acme,daemon:/ws`), String.raw`\\.\pipe\acme,daemon`);
});

for (const [form, listener] of Object.entries(LISTENERS)) {
  test(`daemon-clients: the worker's client reaches a daemon listening on ${form}`, { skip: form === "IPv6" && !ipv6 ? "no IPv6 loopback here" : false }, async () => {
    const dir = await scratch();
    const daemon = await daemonOn(listener, dir);
    try {
      await writeFile(join(dir, "config.json"), JSON.stringify({ daemon: { listen: daemon.listen } }));
      const env = hookEnv({ PASEO_HOME: dir });
      // The worker's own options (server/daemon.ts), `ws` resolved beside the client as on a Paseo install.
      const child = runClient(env, `await workerClientOptions(socketModule(${JSON.stringify(resolve("node_modules/@getpaseo/client/dist/daemon-client.js"))}))`);
      const reached = await daemon.helloOf(child);
      await daemon.close();
      await child.catch(() => undefined);
      assert.equal(reached.path, "/ws");
      assert.match(reached.first, /hello/i);
    } finally { await daemon.close().catch(() => undefined); await rm(dir, { recursive: true, force: true }); }
  });

  test(`daemon-clients: the standalone bridge reaches a daemon listening on ${form}`, { skip: form === "IPv6" && !ipv6 ? "no IPv6 loopback here" : false }, async () => {
    const dir = await scratch();
    const daemon = await daemonOn(listener, dir);
    try {
      await writeFile(join(dir, "config.json"), JSON.stringify({ daemon: { listen: daemon.listen } }));
      // A Paseo install's layout: the client with `ws` beside it.
      const install = join(dir, "install");
      await mkdir(join(install, "node_modules", "@getpaseo"), { recursive: true });
      await symlink(resolve("node_modules/@getpaseo/client"), join(install, "node_modules", "@getpaseo", "client"));
      await symlink(resolve("node_modules/ws"), join(install, "node_modules", "ws"));
      const entry = join(install, "node_modules", "@getpaseo", "client", "dist", "daemon-client.js");
      await writeFile(join(dir, "bridge.mjs"), mcpSource);
      const env = hookEnv({ PASEO_HOME: dir, PASEO_AGENT_ID: "fixture-agent", FOLLOW_UP_CLIENT_ENTRY: entry });
      const child = run(process.execPath, [join(dir, "bridge.mjs"), "call", "workspace_status", "{}"], { env, timeout: REACH_MS });
      const reached = await daemon.helloOf(child);
      await daemon.close();
      await child.catch(() => undefined);
      assert.equal(reached.path, "/ws");
      assert.match(reached.first, /hello/i);
    } finally { await daemon.close().catch(() => undefined); await rm(dir, { recursive: true, force: true }); }
  });
}

// daemon-clients-use-the-local-credential: each client's hello carries the credential Paseo would admit it by.
const TOKEN = "acme".repeat(10) + "-_x";
const LOCAL = { kind: "localCredential", token: TOKEN };
type Hello = { clientId?: string; auth?: { kind: string; token?: string; password?: string } };
// `owner` is the lock's ownerEndpoint; `viaOwner` says the hello must arrive on the owner socket, not the listener.
// `worker` publishes the owner socket in worker-owner-endpoint.json instead, as a 0.22 worker under an older supervisor
// does ("same" names its own supervisor, "other" another one). `noCredential`: the home has no local-credential file.
// `supervisor`: the lock's pid is a process of its own that started before its worker, as after an in-place upgrade.
type Case = { name: string; pid: (listen: string) => string | null; owner?: (dir: string) => string; stale?: boolean; worker?: "same" | "other"; viaOwner?: boolean; noCredential?: boolean; supervisor?: boolean; config?: (listen: string) => string; env?: (dir: string, listen: string) => NodeJS.ProcessEnv; legacy?: boolean; expect: unknown };
// A space and a colon: `ws` would dial `%20` and cut at the colon if the path went through a ws+unix URL.
const ownerSock = (dir: string) => join(dir, "acme owner:1.sock");
const OWNER: Listener = { listen: (_port, dir) => ownerSock(dir), bind: (server, dir) => new Promise((ok, fail) => { server.once("error", fail); server.listen(ownerSock(dir), () => ok(0)); }) };
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid as number;
/** A paseo.pid Paseo would trust: a live pid stamped during this boot. */
const liveStamp = () => ({ pid: process.pid, startedAt: new Date().toISOString(), hostname: "acme-host", uid: 501 });
const WORKER_OWNER = "worker-owner-endpoint.json";
/** What a 0.22 worker under a supervisor up to 0.21.6 publishes (Paseo's publishWorkerOwnerEndpoint): this process is that worker. */
const workerRecord = (ownerEndpoint: string, supervisorPid: number, extra: Record<string, unknown> = {}) => ({ pid: process.pid, supervisorPid, serverId: "acme-server", ownerEndpoint, startedAt: new Date().toISOString(), ...extra });
const linuxBoot = (() => { try { return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null; } catch { return null; } })();
const CASES: Case[] = [
  { name: "the home's daemon listens there", pid: listen => listen, expect: LOCAL },
  { name: "it listens on the IPv4 wildcard", pid: listen => listen.replace("127.0.0.1", "0.0.0.0"), expect: LOCAL },
  { name: "it listens on the IPv6 wildcard, which may not cover IPv4", pid: listen => listen.replace("127.0.0.1", "[::]"), expect: null },
  { name: "it listens on IPv6 loopback, another socket than IPv4's", pid: listen => listen.replace("127.0.0.1", "[::1]"), expect: null },
  { name: "it listens on localhost, which may resolve elsewhere", pid: listen => listen.replace("127.0.0.1", "localhost"), expect: null },
  { name: "paseo.pid names no listener", pid: () => " ", expect: null },
  { name: "PASEO_DAEMON_URL dials the daemon paseo.pid names", pid: listen => listen, env: (_d, listen) => ({ PASEO_DAEMON_URL: `ws://${listen}/ws` }), expect: LOCAL },
  { name: "it listens elsewhere", pid: () => "127.0.0.1:1", expect: null },
  { name: "there's no paseo.pid", pid: () => null, expect: null },
  { name: "PASEO_PASSWORD is set", pid: listen => listen, env: () => ({ PASEO_PASSWORD: "acme-pass" }), expect: { kind: "password", password: "acme-pass" } },
  { name: "PASEO_PASSWORD_FILE is set", pid: listen => listen, env: dir => ({ PASEO_PASSWORD_FILE: join(dir, "acme-pass") }), expect: { kind: "password", password: "acme-file-pass" } },
  { name: "only the legacy password file exists beside a valid token", pid: listen => listen, legacy: true, expect: LOCAL },
  { name: "only the legacy password file exists", pid: () => null, legacy: true, expect: { kind: "password", password: "acme-legacy-pass" } },
  { name: "paseo.pid names an owner socket", pid: listen => listen, owner: ownerSock, viaOwner: true, expect: null },
  { name: "paseo.pid names an owner socket and PASEO_PASSWORD is set", pid: listen => listen, owner: ownerSock, viaOwner: true, env: () => ({ PASEO_PASSWORD: "acme-pass" }), expect: null },
  { name: "paseo.pid names an owner socket and PASEO_PASSWORD_FILE is missing", pid: listen => listen, owner: ownerSock, viaOwner: true, env: dir => ({ PASEO_PASSWORD_FILE: join(dir, "acme-missing") }), expect: null },
  { name: "paseo.pid names an owner socket for a daemon listening elsewhere", pid: () => "127.0.0.1:1", owner: ownerSock, expect: null },
  { name: "a stale paseo.pid names an owner socket", pid: listen => listen, owner: ownerSock, stale: true, expect: LOCAL },
  { name: "paseo.pid names a relative owner socket", pid: listen => listen, owner: () => "acme owner:1.sock", expect: LOCAL },
  { name: "an older supervisor's paseo.pid has no owner socket and its worker publishes one", pid: listen => listen, owner: ownerSock, worker: "same", viaOwner: true, expect: null },
  // A user's setup (2026-12-23, Paseo 0.22.3 with a password on 0.0.0.0): "Password required" on every connect, since
  // Follow-up 2.8.1 dialled the listener with no credential.
  { name: "a password-protected 0.0.0.0 daemon was upgraded under its running supervisor and has no local credential", config: listen => listen.replace("127.0.0.1", "0.0.0.0"), pid: listen => listen.replace("127.0.0.1", "0.0.0.0"), owner: ownerSock, worker: "same", supervisor: true, noCredential: true, viaOwner: true, expect: null },
  { name: "the published worker owner socket belongs to another supervisor", pid: listen => listen, owner: ownerSock, worker: "other", expect: LOCAL },
];

/** HOME is `dir` and PASEO_HOME its default `.paseo`, with a local credential, a bridge and a Paseo install layout. */
async function credentialFixture(dir: string) {
  const home = join(dir, ".paseo");
  await mkdir(join(dir, "paseo-hub", "secrets"), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "local-credential"), `${TOKEN}\n`, { mode: 0o600 });
  await writeFile(join(dir, "acme-pass"), "acme-file-pass\n");
  const install = join(dir, "install");
  await mkdir(join(install, "node_modules", "@getpaseo"), { recursive: true });
  await symlink(resolve("node_modules/@getpaseo/client"), join(install, "node_modules", "@getpaseo", "client"));
  await symlink(resolve("node_modules/ws"), join(install, "node_modules", "ws"));
  await writeFile(join(dir, "bridge.mjs"), mcpSource);
  return { home, entry: join(install, "node_modules", "@getpaseo", "client", "dist", "daemon-client.js") };
}

for (const c of CASES) {
  test(`daemon-clients: worker, bridge, install and move send the right credential when ${c.name}`, async () => {
    const dir = await scratch();
    const supervisor = c.supervisor ? spawn("sleep", ["300"], { stdio: "ignore" }) : null;
    try {
      const { home, entry } = await credentialFixture(dir);
      if (c.noCredential) await rm(join(home, "local-credential"), { force: true });
      if (c.legacy) await writeFile(join(dir, "paseo-hub", "secrets", "daemon-password"), "acme-legacy-pass\n");
      // The watchdog's job as the worker serializes it into FOLLOW_UP_UPDATE_JOB (index.server.ts).
      const job = `JSON.parse(JSON.stringify({ clientEntry: ${JSON.stringify(entry)}, daemon: await daemonOptions(), auth: { home: paseoHome } }))`;
      const watchdog = (id: string) => (env: NodeJS.ProcessEnv) => runClient(env, `jobClientOptions(${job}, ${JSON.stringify(id)})`);
      const clients: Record<string, [string, (env: NodeJS.ProcessEnv) => Promise<unknown>]> = {
        worker: ["follow-up-worker", env => runClient(env, `await workerClientOptions(socketModule(${JSON.stringify(entry)}))`)],
        bridge: ["follow-up-mcp", env => run(process.execPath, [join(dir, "bridge.mjs"), "call", "workspace_status", "{}"], { env: { ...env, PASEO_AGENT_ID: "fixture-agent", FOLLOW_UP_CLIENT_ENTRY: entry }, timeout: REACH_MS })],
        install: ["follow-up-updater", watchdog("follow-up-updater")],
        move: ["follow-up-mover", watchdog("follow-up-mover")],
      };
      for (const [name, [clientId, start]] of Object.entries(clients)) {
        const daemon = await daemonOn(LISTENERS["host:port"], dir);
        const owner = c.owner ? await daemonOn(OWNER, dir) : null;
        try {
          await writeFile(join(home, "config.json"), JSON.stringify({ daemon: { listen: c.config?.(daemon.listen) ?? daemon.listen } }));
          const pid = c.pid(daemon.listen);
          await rm(join(home, "paseo.pid"), { force: true });
          await rm(join(home, WORKER_OWNER), { force: true });
          const owned = c.owner && !c.worker ? { ...liveStamp(), ...(c.stale ? { pid: deadPid() } : {}), ownerEndpoint: c.owner(dir) } : c.worker ? { ...liveStamp(), ...(supervisor ? { pid: supervisor.pid } : {}), serverId: "acme-server" } : {};
          if (pid !== null) await writeFile(join(home, "paseo.pid"), JSON.stringify({ pid: 1, listen: pid, ...owned }));
          if (c.worker) await writeFile(join(home, WORKER_OWNER), JSON.stringify(workerRecord(c.owner!(dir), c.worker === "same" ? supervisor?.pid ?? process.pid : process.pid + 1)));
          const env = hookEnv({ HOME: dir, PASEO_HOME: home });
          const child = start({ ...env, ...c.env?.(dir, daemon.listen) });
          const hello = JSON.parse((await (c.viaOwner ? owner! : daemon).helloOf(child)).first) as Hello;
          await daemon.close(); await owner?.close();
          await child.catch(() => undefined);
          assert.equal(hello.clientId, clientId, `${name} reached the ${c.viaOwner ? "owner socket" : "listener"}`);
          assert.deepEqual(hello.auth ?? null, c.expect, `${name}'s hello`);
        } finally { await daemon.close().catch(() => undefined); await owner?.close().catch(() => undefined); }
      }
    } finally { supervisor?.kill("SIGKILL"); await rm(dir, { recursive: true, force: true }); }
  });
}

test("daemon-clients: the local credential is read at each connect, in Paseo's shape, for the listener paseo.pid names", async () => {
  const dir = await scratch();
  try {
    const url = "ws://127.0.0.1:6767/ws";
    const { localCredential } = daemonAuth(dir, url) as { localCredential: () => string | undefined };
    assert.equal(localCredential(), undefined, "no paseo.pid");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "127.0.0.1:6768" }));
    await writeFile(join(dir, "local-credential"), `${TOKEN}\n`);
    assert.equal(localCredential(), undefined, "another port");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "6767" }));
    assert.equal(localCredential(), undefined, "Paseo writes TCP as host:port, so a bare number is a relative socket's name");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "127.0.0.1:6767" }));
    assert.equal(localCredential(), TOKEN);
    await writeFile(join(dir, "local-credential"), "not-a-token\n");
    assert.equal(localCredential(), undefined, "malformed token");
    const rotated = TOKEN.replace("acme", "beta");
    await writeFile(join(dir, "local-credential"), `${rotated}\n`);
    assert.equal(localCredential(), rotated, "a rotated token is read on the next connect");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "127.0.0.1:80" }));
    assert.equal(localCredentialFor(dir, "ws://127.0.0.1/ws"), rotated, "port 80 is ws's default");
    assert.equal(localCredentialFor(dir, "wss://127.0.0.1/ws"), null, "wss is another transport, on 443");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "127.0.0.1:6767" }));
    assert.equal(localCredentialFor(dir, "ws://[::1]:6767/ws"), null, "IPv6 loopback is another listener");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "[::1]:6767" }));
    assert.equal(localCredentialFor(dir, url), null, "IPv4 loopback is another listener");
    assert.equal(localCredentialFor(dir, "ws://[::1]:6767/ws"), rotated);
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "0.0.0.0:6767" }));
    assert.equal(localCredentialFor(dir, "ws://[::1]:6767/ws"), null, "an IPv4 wildcard doesn't cover IPv6");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "" }));
    assert.equal(localCredentialFor(dir, url), null, "a blank listener isn't Paseo's default");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "10.0.0.1:6767" }));
    assert.equal(localCredentialFor(dir, "ws://10.0.0.2:6767/ws"), null, "another host");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: join(dir, "acme.sock") }));
    assert.equal(localCredentialFor(dir, `ws+unix://${join(dir, "acme.sock")}:/ws`), rotated);
    assert.equal(localCredentialFor(dir, url), null);
    const underHome = fileTempDir(".fu-sock-", homedir());
    try {
      await writeFile(join(underHome, "local-credential"), `${rotated}\n`);
      await writeFile(join(underHome, "paseo.pid"), JSON.stringify({ listen: join(underHome, "acme.sock") }));
      assert.equal(localCredentialFor(underHome, `ws+unix://~/${relative(homedir(), join(underHome, "acme.sock"))}:/ws`), rotated, "~ is the user's home, as the socket factory dials it");
    } finally { await rm(underHome, { recursive: true, force: true }); }
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: `unix://${join(dir, "acme.sock")}` }));
    assert.equal(localCredentialFor(dir, `ws+unix://${join(dir, "acme.sock")}:/ws`), rotated, "a unix:// lock");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: `${join(dir, "acme.sock")} ` }));
    assert.equal(localCredentialFor(dir, `ws+unix://${join(dir, "acme.sock")}:/ws`), null, "a trailing space names another file");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "[::]:6767" }));
    assert.equal(localCredentialFor(dir, "ws://[::1]:6767/ws"), rotated, "an IPv6 wildcard covers IPv6 loopback");
    assert.equal(localCredentialFor(dir, url), null, "an IPv6 wildcard may not cover IPv4");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "localhost:6767" }));
    assert.equal(localCredentialFor(dir, "ws://localhost:6767/ws"), null, "a hostname may resolve to another listener");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: join(dir, "acme") }));
    assert.equal(localCredentialFor(dir, `ws+unix://${join(dir, "acme?daemon.sock")}:/ws`), null, "ws dials the name past the ?");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: join(dir, "acme?daemon.sock") }));
    assert.equal(localCredentialFor(dir, `ws+unix://${join(dir, "acme?daemon.sock")}:/ws`), rotated, "a ? in the name round-trips through ws");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: join(dir, "acme daemon.sock") }));
    assert.equal(localCredentialFor(dir, `ws+unix://${join(dir, "acme daemon.sock")}:/ws`), null, "ws would dial the %20 spelling");
    await writeFile(join(dir, "paseo.pid"), JSON.stringify({ listen: "~/acme.sock" }));
    assert.equal(localCredentialFor(dir, `ws+unix://${join(dir, "acme.sock")}:/ws`), null, "a lock's ~ path is ambiguous: no token");
    assert.deepEqual(daemonAuth(dir, url, "acme-pass", "acme-legacy"), { password: "acme-pass" });
    const legacy = daemonAuth(dir, url, undefined, "acme-legacy") as { password?: string; localCredential?: () => string | undefined };
    assert.equal(legacy.password, "acme-legacy");
    assert.equal(typeof legacy.localCredential, "function", "the legacy file sits behind the local credential");
    assert.deepEqual(daemonAuth(null, url), {});
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("daemon-clients: the owner socket a live paseo.pid names replaces the address and the credential, when the client can dial it", async () => {
  const dir = await scratch();
  try {
    const url = "ws://127.0.0.1:6767/ws", sock = ownerSock(dir), pipe = String.raw`\\.\pipe\paseo-owner-acme`;
    const lock = (ownerEndpoint: unknown, extra: Record<string, unknown> = {}) => writeFile(join(dir, "paseo.pid"), JSON.stringify({ ...liveStamp(), listen: "0.0.0.0:6767", ownerEndpoint, ...extra }));
    const passwords = () => ({ password: "acme-pass", fallback: "acme-legacy" });
    const unread = () => { throw new Error("passwords read for the owner socket"); };
    await writeFile(join(dir, "local-credential"), `${TOKEN}\n`);
    await lock(sock);
    assert.equal(ownerEndpointFor(dir, url), sock);
    const access = daemonAccess(WsWebSocket as never, dir, url, unread);
    assert.equal(access.url, `ws+unix://${sock}:/ws`, "the address Follow-up logs");
    assert.deepEqual(Object.keys(access).sort(), ["url", "webSocketFactory"], "no credential goes to the owner socket");
    assert.deepEqual(daemonAccess(null, dir, url, passwords), { url, password: "acme-pass" }, "Node's built-in WebSocket can't open the socket: keep the listener");
    // What `ws` is handed: the literal path through createConnection, never a ws+unix URL it would re-parse.
    for (const endpoint of [pipe, sock]) {
      await lock(endpoint);
      const opened: { url: string; options: { createConnection?: () => { destroy(): void } } }[] = [];
      class Ws { constructor(u: string, _p: unknown, options: any) { opened.push({ url: u, options }); } }
      daemonAccess(Ws as never, dir, url).webSocketFactory!(`ws+unix://${endpoint}:/ws`, {} as never);
      assert.equal(opened[0].url, "ws://localhost/ws");
      const socket = opened[0].options.createConnection!() as unknown as { once(e: string, f: (error: Error) => void): void; destroy(): void };
      const error = await new Promise<Error>(ok => socket.once("error", ok));
      socket.destroy();
      assert.ok(error.message.endsWith(` ${endpoint}`), `dials the literal path: ${error.message}`);
    }
    for (const odd of ["acme-owner.sock", "~/acme-owner.sock", `unix://${sock}`, "", 7, null]) {
      await lock(odd);
      assert.equal(ownerEndpointFor(dir, url), null, `ownerEndpoint ${JSON.stringify(odd)}`);
      assert.equal(daemonAccess(WsWebSocket as never, dir, url).url, url);
    }
    const stale: [string, Record<string, unknown>][] = [
      ["a dead pid", { pid: deadPid() }],
      ["a lock from before this boot", { startedAt: "2001-01-01T00:00:00.000Z" }],
      ["no pid", { pid: undefined }],
      ["a pid that isn't a number", { pid: "1" }],
      ["no startedAt", { startedAt: undefined }],
      ["a startedAt that isn't a date", { startedAt: "acme" }],
      ["no hostname", { hostname: undefined }],
      ["no uid", { uid: undefined }],
      ["a bootId that isn't a string", { bootId: 7 }],
      ["a heartbeat that isn't true", { heartbeat: false }],
      ["a desktopManaged that isn't a boolean", { desktopManaged: "yes" }],
      ...(linuxBoot ? [["another boot's bootId", { bootId: "acme-other-boot" }] as [string, Record<string, unknown>]] : []),
    ];
    for (const [why, extra] of stale) {
      await lock(sock, extra);
      assert.equal(ownerEndpointFor(dir, url), null, why);
      assert.deepEqual(daemonAccess(WsWebSocket as never, dir, url, passwords).url, url, `${why}: the listener, with its password`);
    }
    if (linuxBoot) {
      await lock(sock, { bootId: linuxBoot, startedAt: "2001-01-01T00:00:00.000Z" });
      assert.equal(ownerEndpointFor(dir, url), sock, "on Linux this boot's bootId outranks the clock");
    }
    // An in-place upgrade: the older supervisor's lock has no ownerEndpoint; its 0.22 worker publishes one beside it.
    const older = (record: Record<string, unknown> | null, extra: Record<string, unknown> = {}) => Promise.all([
      writeFile(join(dir, "paseo.pid"), JSON.stringify({ ...liveStamp(), listen: "0.0.0.0:6767", serverId: "acme-server", ...extra })),
      record ? writeFile(join(dir, WORKER_OWNER), JSON.stringify(record)) : rm(join(dir, WORKER_OWNER), { force: true }),
    ]);
    await older(workerRecord(sock, process.pid));
    assert.equal(ownerEndpointFor(dir, url), sock, "the worker's published owner socket");
    assert.deepEqual(Object.keys(daemonAccess(WsWebSocket as never, dir, url, unread)).sort(), ["url", "webSocketFactory"], "no credential to the worker's owner socket");
    const ignored: [string, Record<string, unknown> | null, Record<string, unknown>?][] = [
      ["no record", null],
      ["another supervisor's worker", workerRecord(sock, process.pid + 1)],
      ["another server's worker", workerRecord(sock, process.pid, { serverId: "acme-other" })],
      ["a lock without a serverId", workerRecord(sock, process.pid), { serverId: undefined }],
      ["a worker that is gone", workerRecord(sock, process.pid, { pid: deadPid() })],
      ["a worker from before this boot", workerRecord(sock, process.pid, { startedAt: "2001-01-01T00:00:00.000Z" })],
      ["a record without startedAt", workerRecord(sock, process.pid, { startedAt: undefined })],
      ["a record whose startedAt isn't a date", workerRecord(sock, process.pid, { startedAt: "acme" })],
      ["a worker pid of 0 (the caller's process group)", workerRecord(sock, process.pid, { pid: 0 })],
      ["a negative worker pid (a process group)", workerRecord(sock, process.pid, { pid: -process.pid })],
      ["a fractional worker pid", workerRecord(sock, process.pid, { pid: process.pid + 0.5 })],
      ["a relative worker owner socket", workerRecord("acme owner:1.sock", process.pid)],
      ["a stale lock", workerRecord(sock, process.pid), { pid: deadPid() }],
      ["a lock for another listener", workerRecord(sock, process.pid), { listen: "127.0.0.1:1" }],
    ];
    for (const [why, record, extra] of ignored) {
      await older(record, extra);
      assert.equal(ownerEndpointFor(dir, url), null, why);
    }
    await writeFile(join(dir, WORKER_OWNER), "{not json");
    assert.equal(ownerEndpointFor(dir, url), null, "a torn record");
    await older(workerRecord(String.raw`\\.\pipe\paseo-other`, process.pid), { ownerEndpoint: sock });
    assert.equal(ownerEndpointFor(dir, url), sock, "the lock's own ownerEndpoint wins over the worker's");
    await rm(join(dir, WORKER_OWNER), { force: true });
    await lock(sock, { serverId: null, desktopManaged: true, heartbeat: true });
    assert.equal(ownerEndpointFor(dir, url), sock, "Paseo's optional fields");
    await lock(sock, { listen: "127.0.0.1:1" });
    assert.equal(ownerEndpointFor(dir, url), null, "another daemon's owner socket");
    await lock(sock);
    assert.equal(ownerEndpointFor(dir, "ws://10.0.0.2:6767/ws"), null, "PASEO_DAEMON_URL elsewhere");
    await rm(join(dir, "paseo.pid"), { force: true });
    assert.equal(ownerEndpointFor(dir, url), null, "no paseo.pid");
    assert.deepEqual(daemonAccess(null, null, undefined), {});
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("daemon-clients: daemonPasswords reads the explicit password, its file, then the legacy file for the default home only", async () => {
  const dir = await scratch();
  try {
    await writeFile(join(dir, "acme-pass"), "acme-file-pass\n");
    assert.deepEqual(daemonPasswords(dir, { PASEO_PASSWORD: "acme-pass", PASEO_PASSWORD_FILE: join(dir, "acme-pass") }), { password: "acme-pass" });
    assert.deepEqual(daemonPasswords(dir, { PASEO_PASSWORD_FILE: join(dir, "acme-pass") }), { password: "acme-file-pass" });
    assert.throws(() => daemonPasswords(dir, { PASEO_PASSWORD_FILE: join(dir, "acme-missing") }), /ENOENT/, "an unreadable file still fails the listener's auth");
    assert.deepEqual(daemonPasswords(dir, {}), {}, "the legacy file belongs to the default home only");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("daemon-clients: the shared factory takes the real DaemonClient to a socket with a ~ path", async () => {
  const dir = fileTempDir(".fu-sock-", homedir());
  const listener: Listener = { listen: (_port, d) => "~/" + d.slice(homedir().length + 1) + "/acme.sock", bind: (server, d) => new Promise(ok => server.listen(join(d, "acme.sock"), () => ok(0))) };
  const daemon = await daemonOn(listener, dir);
  try {
    const client = new DaemonClient({ url: daemonUrl({ daemon: { listen: daemon.listen } }), clientId: "acme", clientType: "cli", reconnect: { enabled: false }, connectTimeoutMs: 2000, webSocketFactory: daemonSocketFactory(WsWebSocket, homedir()) } as any);
    void client.connect().catch(() => undefined);
    assert.equal((await daemon.reached).path, "/ws");
    await client.close().catch(() => undefined);
  } finally { await daemon.close(); await rm(dir, { recursive: true, force: true }); }
});

test("daemon-clients: a failed connection logs its real cause once, then again only when it changes or after a reconnect", async () => {
  const lines: string[] = [];
  let next: () => Promise<Daemon> = async () => { throw new Error(daemonFailure("ws+unix:///tmp/acme.sock:/ws", new Error("connect ENOENT /tmp/acme.sock"))); };
  // Each try a reopen gap after the last (one-connect-per-probe-while-paseo-is-down holds tries closer than that).
  let now = 0;
  const connect = sharedDaemon(() => next(), { log: line => lines.push(line), now: () => now });
  const attempt = () => { now += REOPEN_GAP_MS; return connect(async () => true).catch(() => false); };
  await attempt(); await attempt(); await attempt();
  assert.deepEqual(lines, ["[follow-up] can't connect to Paseo at /tmp/acme.sock: connect ENOENT /tmp/acme.sock"]);
  next = async () => { throw new Error("connect ECONNREFUSED"); };
  await attempt(); await attempt();
  assert.equal(lines.length, 2);
  const live = { close: async () => undefined, connectionState: { status: "connected" } } as unknown as Daemon;
  next = async () => live;
  assert.equal(await attempt(), true);
  await connect(async () => { (live as any).connectionState.status = "disconnected"; throw new Error("dropped"); }).catch(() => undefined);
  next = async () => { throw new Error("connect ECONNREFUSED"); };
  await attempt();
  assert.equal(lines.length, 3, "after a connection opened, the same cause is news again");
});

test("daemon-clients: the logged address carries no credentials", () => {
  assert.equal(daemonFailure("wss://acme:secret@example.com/ws?token=abc", new Error("boom")), "can't connect to Paseo at wss://example.com/ws: boom");
});

test("daemon-clients: every DaemonClient Follow-up builds gets the shared WebSocket factory", async () => {
  const builders: Record<string, RegExp> = {
    "server/daemon.ts": /new module\.DaemonClient\(options\)/,
    "server/mcp.mjs": /new DaemonClient\(\{[^\n]*\.\.\.access \}\)/,
    "server/update-watchdog.mjs": /new DaemonClient\(jobClientOptions\(job, /,
  };
  for (const dir of ["server", "shared"]) {
    for (const file of await readdir(dir)) {
      if (!/\.(?:ts|mjs)$/.test(file) || file.endsWith("-source.ts")) continue;
      const path = `${dir}/${file}`, text = await readFile(path, "utf8");
      const built = (text.match(/new (?:module\.)?DaemonClient\(/g) ?? []).length;
      if (!built) continue;
      assert.ok(builders[path], `${path} builds a DaemonClient outside the known builders`);
      assert.match(text, builders[path], `${path} builds a DaemonClient without daemonAccess`);
      assert.match(text, /daemonAccess\(/, `${path} builds a DaemonClient without daemonAccess`);
    }
  }
  const worker = await readFile("server/daemon.ts", "utf8");
  assert.match(worker, /const options = await workerClientOptions\(\);\n\s*const client = traceDaemon\(new module\.DaemonClient\(options\)\)/);
  const watchdog = await readFile("server/update-watchdog.mjs", "utf8");
  assert.equal((watchdog.match(/new DaemonClient\(jobClientOptions\(job, /g) ?? []).length, 2);
  assert.match(watchdog, /return \{ \.\.\.job\.daemon, \.\.\.daemonAccess\(socketBesideClient\(job\.clientEntry\), job\.auth\?\.home, /);
  assert.match(worker, /\.\.\.daemonAccess\(ws, paseoHome, /);
  assert.match(await readFile("index.server.ts", "utf8"), /daemon: await daemonOptions\(\), auth: \{ home: paseoHome \}/, "the job carries no password");
});

test("daemon-clients: diagnostics say why the versions are unknown when Paseo can't be reached", async () => {
  const { versionsSection } = await import("../server/report-issue-adapter");
  const down = async () => { throw new Error(daemonFailure("ws+unix:///tmp/acme.sock:/ws", new Error("connect ENOENT /tmp/acme.sock"))); };
  const section = await versionsSection({ updates: down, serverInfo: down } as never);
  const why = "unknown (can't connect to Paseo at /tmp/acme.sock: connect ENOENT /tmp/acme.sock)";
  assert.deepEqual(section.rows, [["Follow-up", why], ["Paseo", `daemon ${why}`]]);
  const up = await versionsSection({ updates: async () => ({ version: "9.9.9", channel: "beta", installKind: "npm", mode: "notify", history: [] }), serverInfo: async () => ({ version: "0.18.1" }) } as never);
  assert.deepEqual(up.rows, [["Follow-up", "9.9.9 (beta channel, installed from npm, updates: notify)"], ["Paseo", "daemon 0.18.1"]]);
});
