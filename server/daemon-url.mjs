/**
 * Follow-up's daemon address and connection rules (worker, standalone bridge, update watchdog), on top of the kit's
 * shared `daemon-endpoint` module (vendored in server/daemon-endpoint/; scripts/build.mjs inlines both). The URL is
 * the form Follow-up passes around (the watchdog gets it in its job), so a socket or pipe stays `ws+unix://<path>:/ws`
 * and each client turns it back into the kit's endpoint where it connects.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { uptime } from "node:os";
import { connect } from "node:net";
import { describeConnectFailure, endpointFromListen, endpointFromUrl, findWebSocket, webSocketFactory } from "./daemon-endpoint/index.mjs";

/**
 * One config-to-URL rule. Match Paseo's getMainListenAddress (the kit's endpointFromListen): socket/pipe paths are
 * literal; TCP lists use the trimmed first entry; `override` (PASEO_DAEMON_URL) wins.
 */
export function daemonUrl(config, override) {
  if (override) return override;
  const endpoint = endpointFromListen(config.daemon?.listen);
  return endpoint.socketPath === null ? endpoint.url : `ws+unix://${endpoint.socketPath}:/ws`;
}

/** The socket or pipe path of a `ws+unix://<path>:/ws` address (a leading `~` is `home`), or null for TCP. */
export function daemonSocketPath(url, home) {
  return endpointFromUrl(url, home).socketPath;
}

/**
 * The `ws` package Paseo ships beside its client (`entry`, the client's resolved path), or null. Node's built-in
 * WebSocket, DaemonClient's default, can't open a socket or a pipe.
 */
export function socketBesideClient(entry) {
  return findWebSocket([() => entry]);
}

/**
 * The WebSocket every Follow-up daemon client opens (worker, bridge, update watchdog), for every way Paseo listens:
 * `WebSocket` is the `ws` package Paseo ships beside its client, given the path for a socket or pipe, as Paseo's own
 * CLI connects. A DaemonClient left on its default uses Node's built-in WebSocket, which rejects `ws+unix://`
 * ("expected a ws: or wss: url"), so a daemon listening on a socket was never reached (daemon-clients-reach-every-listener).
 */
export function daemonSocketFactory(WebSocket, home) {
  return (url, options) => {
    const endpoint = endpointFromUrl(url, home);
    return webSocketFactory(WebSocket, endpoint)(endpoint.url, options);
  };
}

/** A connection failure as one log line: the address (no credentials, no query) and the client's own reason. */
export function daemonFailure(url, error) {
  return describeConnectFailure(endpointFromUrl(url), error);
}

// What a numeric bind covers within its own family; a hostname or a cross-family match may reach another listener.
const COVERS = { "0.0.0.0": ["127.0.0.1"], "[::]": ["[::1]"] };
const NUMERIC = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/;
function tcpTarget(endpoint) {
  const { protocol, hostname, port } = new URL(endpoint.url);
  return protocol === "ws:" && NUMERIC.test(hostname) ? { host: hostname, port: port || "80" } : null;
}
/** The socket path `ws` dials for this endpoint: it re-parses the URL and splits `pathname + search` at a colon. */
function dialledSocket(endpoint) {
  const url = new URL(`ws+unix://${endpoint.socketPath}:/ws`);
  return (url.pathname + url.search).split(":")[0];
}
/** The absolute socket path Paseo bound, exactly as its lock records it, or null. */
function boundSocket(listen) {
  const path = listen.startsWith("unix://") ? listen.slice("unix://".length) : listen;
  return path.startsWith("/") ? path : null;
}
function covers(listen, dialled) {
  const socket = boundSocket(listen);
  if (socket || dialled.socketPath) return Boolean(socket && dialled.socketPath && dialledSocket(dialled) === socket);
  // Paseo's lock writes TCP as host:port; a bare listen there is a relative socket's name, never a port.
  if (!listen.includes(":")) return false;
  const b = tcpTarget(endpointFromListen(listen, homedir())), d = tcpTarget(dialled);
  return Boolean(b && d && b.port === d.port && (b.host === d.host || COVERS[b.host]?.includes(d.host)));
}

/** `home`'s paseo.pid, only while it says that daemon listens at `url` (Paseo's CLI rule), else null. */
function lockFor(home, url) {
  try {
    const lock = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8"));
    if (typeof lock.listen !== "string" || !lock.listen.trim()) return null;
    // The dialled `~` expands as daemonSocketFactory dials it; the lock's path is taken literally.
    return covers(lock.listen, endpointFromUrl(url, homedir())) ? lock : null;
  } catch {
    return null;
  }
}

/** `home`'s local-credential token, only while its paseo.pid says that daemon listens at `url`. */
export function localCredentialFor(home, url) {
  if (!lockFor(home, url)) return null;
  try {
    const token = readFileSync(join(home, "local-credential"), "utf8").trim();
    return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

function linuxBootId() {
  try { return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null; } catch { return null; }
}
const optional = (value, type) => value === undefined || typeof value === type;
/** Paseo's isStampedProcessRunning: stamped during this boot (its bootId on Linux, else the clock) and its pid running. */
// pid 0 or below would probe a process group; an unparseable startedAt (NaN) must fail the boot check, not pass it.
function stampedRunning(stamp) {
  if (!Number.isInteger(stamp.pid) || stamp.pid <= 0) return false;
  const thisBoot = linuxBootId();
  if (typeof stamp.bootId === "string" && stamp.bootId && thisBoot) { if (stamp.bootId !== thisBoot) return false; }
  else if (!(Date.parse(stamp.startedAt) >= Date.now() - uptime() * 1000 - 5000)) return false;
  try { process.kill(stamp.pid, 0); return true; } catch (error) { return error?.code === "EPERM"; }
}
/** Paseo's parsePidLockInfo, then isPidLockOwnerRunning: a malformed lock, or one from another boot or a gone pid, is abandoned. */
function lockOwnerRunning(lock) {
  if (!Number.isInteger(lock.pid) || lock.pid <= 0 || typeof lock.startedAt !== "string" || typeof lock.hostname !== "string") return false;
  if (typeof lock.uid !== "number" || !Number.isFinite(lock.uid) || !optional(lock.bootId, "string") || !optional(lock.ownerEndpoint, "string")) return false;
  if (!(optional(lock.serverId, "string") || lock.serverId === null) || !optional(lock.desktopManaged, "boolean") || ![undefined, true].includes(lock.heartbeat)) return false;
  return stampedRunning(lock);
}
/**
 * Paseo's withWorkerOwnerEndpoint (0.22.0+): a supervisor up to 0.21.6 kept running through an in-place upgrade writes
 * no ownerEndpoint, so its 0.22 worker publishes one in worker-owner-endpoint.json. Used only for a lock with a
 * listener and a serverId and no ownerEndpoint, and only while that supervisor's worker for that server runs.
 */
function workerOwnerEndpoint(home, lock) {
  if (lock.ownerEndpoint || !lock.listen || typeof lock.serverId !== "string" || !lock.serverId) return undefined;
  try {
    const record = JSON.parse(readFileSync(join(home, "worker-owner-endpoint.json"), "utf8"));
    if (!record || typeof record !== "object" || typeof record.pid !== "number" || typeof record.startedAt !== "string" || !optional(record.bootId, "string")) return undefined;
    if (record.supervisorPid !== lock.pid || record.serverId !== lock.serverId || typeof record.ownerEndpoint !== "string") return undefined;
    return stampedRunning(record) ? record.ownerEndpoint : undefined;
  } catch {
    return undefined;
  }
}

/** The owner socket or pipe a live paseo.pid records (or its worker publishes) for the daemon at `url`: absolute, taken literally, else null. */
export function ownerEndpointFor(home, url) {
  const lock = lockFor(home, url);
  if (!lock || !lockOwnerRunning(lock)) return null;
  const owner = lock.ownerEndpoint || workerOwnerEndpoint(home, lock);
  return typeof owner === "string" && (owner.startsWith("/") || owner.startsWith("\\\\.\\pipe\\")) ? owner : null;
}

// `ws` re-parses a ws+unix URL (a pipe name is invalid, `%20` and `:` change the path): dial the literal path.
function ownerSocketFactory(WebSocket, path) {
  return (_url, options) => new WebSocket("ws://localhost/ws", options?.protocols, { headers: options?.headers, createConnection: () => connect(path), maxPayload: 100 * 1024 * 1024 });
}

/** PASEO_PASSWORD, else PASEO_PASSWORD_FILE (throws when unreadable), else the legacy file for the default home. */
export function daemonPasswords(home, env = process.env) {
  if (env.PASEO_PASSWORD) return { password: env.PASEO_PASSWORD };
  const file = env.PASEO_PASSWORD_FILE ? readFileSync(env.PASEO_PASSWORD_FILE, "utf8").trim() : "";
  if (file) return { password: file };
  if (home !== join(homedir(), ".paseo")) return {};
  try {
    const fallback = readFileSync(join(homedir(), "paseo-hub/secrets/daemon-password"), "utf8").trim();
    return fallback ? { fallback } : {};
  } catch {
    return {};
  }
}

/** DaemonClient's auth: `password` (explicit) wins, then `home`'s checked local credential, then `fallback` (legacy file). */
export function daemonAuth(home, url, password, fallback) {
  if (password) return { password };
  const local = home && url ? { localCredential: () => localCredentialFor(home, url) ?? undefined } : {};
  return { ...(fallback ? { password: fallback } : {}), ...local };
}

/** A DaemonClient's url, WebSocket and auth: the owner socket wins, with no credential; `passwords` runs only without it. */
export function daemonAccess(WebSocket, home, url, passwords = () => ({})) {
  const owner = WebSocket && home && url ? ownerEndpointFor(home, url) : null;
  if (owner) return { url: daemonUrl({ daemon: { listen: owner } }), webSocketFactory: ownerSocketFactory(WebSocket, owner) };
  const { password, fallback } = passwords();
  const socket = WebSocket ? { webSocketFactory: daemonSocketFactory(WebSocket, homedir()) } : {};
  return { ...socket, ...(url ? { url } : {}), ...daemonAuth(home, url, password, fallback) };
}
