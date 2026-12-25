// A computer's gh to try things on: the real gh in temporary folders, a session bus and a keyring of its own, and an
// invented GitHub. No account, code or token here exists; tokens are only ever compared as hashes, never printed.
import { createHash } from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { tempDir } from "./store-temp-dir";
import { until } from "./until";

const TOOLS = ["/usr/bin/gh", "/usr/bin/dbus-daemon", "/usr/bin/dbus-send", "/usr/bin/gnome-keyring-daemon"];
/** Why the lab can't run here, or false. */
export const noLab = TOOLS.some(t => !existsSync(t)) ? "needs gh, dbus-daemon and gnome-keyring-daemon" : false;
export const HOST = "github.localhost", CODE = "ACME-1234";
const hash = (text: string) => text ? createHash("sha256").update(text).digest("hex").slice(0, 12) : "none";

export async function ghLab(t: { after(fn: () => unknown): void }) {
  const root = await tempDir(t as never, "gh-lab-"), at = (name: string) => join(root, name);
  for (const name of ["home", "computer", "run", "follow-up"]) await mkdir(at(name), { mode: 0o700 });
  // Who the person says yes as on GitHub's page; null: nobody has yet.
  const github = { as: null as string | null, tokens: new Map<string, string>(), hosts: new Set<string>() };
  let made = 0;
  const server = createServer((req, res) => {
    req.resume(); req.on("end", () => {
      const url = new URL(req.url!, "http://api"); github.hosts.add(url.hostname);
      const json = (value: unknown, status = 200) => void res.writeHead(status, { "content-type": "application/json", "x-oauth-scopes": "repo, read:org, gist" }).end(JSON.stringify(value));
      if (url.pathname === "/login/device/code") return json({ device_code: "device-invented", user_code: CODE, verification_uri: `http://${HOST}/login/device`, expires_in: 15 * 60, interval: 1 });
      if (url.pathname === "/login/oauth/access_token") {
        if (!github.as) return json({ error: "authorization_pending" });
        const token = `gho_invented${++made}`.padEnd(40, "0"); github.tokens.set(token, github.as);
        return json({ access_token: token, token_type: "bearer", scope: "repo,read:org,gist" });
      }
      const login = github.tokens.get(String(req.headers.authorization).replace(/^\w+ /, ""));
      if (!login) return json({ message: "Bad credentials" }, 401);
      json(url.pathname.endsWith("graphql") ? { data: { viewer: { login } } } : { login });
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const plain = { PATH: "/usr/bin:/bin", HOME: at("home"), XDG_RUNTIME_DIR: at("run"), XDG_DATA_HOME: at("home/data"), XDG_CONFIG_HOME: at("home/config") };
  const started: ChildProcess[] = []; t.after(() => { for (const child of started) child.kill(); });
  const bus = spawn("/usr/bin/dbus-daemon", ["--session", "--nofork", "--nopidfile", "--print-address=1", `--address=unix:path=${at("run/bus")}`], { env: plain, stdio: ["ignore", "pipe", "ignore"] }); started.push(bus);
  const address = await new Promise<string>((ok, no) => { bus.stdout!.once("data", d => ok(String(d).trim())); bus.once("exit", () => no(new Error("no session bus"))); });
  const keyring = spawn("/usr/bin/gnome-keyring-daemon", ["--foreground", "--unlock", "--components=secrets"], { env: { ...plain, DBUS_SESSION_BUS_ADDRESS: address }, stdio: ["pipe", "ignore", "ignore"] }); started.push(keyring);
  keyring.stdin!.end("invented");
  // It says nothing once it is up; the bus knows.
  const owned = () => new Promise<boolean>(done => execFile("/usr/bin/dbus-send", ["--session", "--print-reply", "--dest=org.freedesktop.DBus", "/", "org.freedesktop.DBus.NameHasOwner", "string:org.freedesktop.secrets"], { env: { ...plain, DBUS_SESSION_BUS_ADDRESS: address }, timeout: 5_000 }, (_e, out) => done(/true/.test(out))));
  await until(owned, "the keyring");
  const env = { ...plain, DBUS_SESSION_BUS_ADDRESS: address, GH_CONFIG_DIR: at("computer"), HTTP_PROXY: base, HTTPS_PROXY: "http://127.0.0.1:9", FOLLOW_UP_GH_BIN: "/usr/bin/gh", GH_PROMPT_DISABLED: "1", NO_COLOR: "1" };
  /** The computer's own gh, as a person or an extension runs it. */
  const gh = (...args: string[]) => new Promise<{ code: number; out: string }>(done => execFile("/usr/bin/gh", args, { env, timeout: 20_000 }, (error, stdout, stderr) => done({ code: error ? Number(error.code) || 1 : 0, out: `${stdout}${stderr}`.trim() })));
  const signIn = async (login: string, ...more: string[]) => { github.as = login; const { code } = await gh("auth", "login", "--hostname", HOST, "--web", ...more); github.as = null; if (code) throw new Error(`${login} couldn't sign in`); };
  const token = async (...more: string[]) => { const said = await gh("auth", "token", "--hostname", HOST, ...more); return said.code ? "none" : hash(said.out); };
  /** What the computer's gh answers now; tokens as hashes. `kept`: what its file says, in any order: a switch writes the same lines in another one. */
  const answers = async () => ({ plain: await token(), secure: await token("--secure-storage"), status: hash((await gh("auth", "status", "--hostname", HOST)).out), kept: hash((await readFile(at("computer/hosts.yml"), "utf8").catch(() => "")).split("\n").sort().join("\n")) });
  return { env, dir: at("follow-up"), base, github, gh, signIn, token, answers };
}
