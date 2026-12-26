import { spawn } from "node:child_process";
import { cacheAge } from "../shared/cache-age";
import { GithubOffError, isGithubOff } from "../shared/github-setup";
import { GITHUB_CODE_MS, type GithubLogin, type GithubSignInView, type GithubStep } from "../shared/github-signin";
import { DEAD_BUS, GithubAuthError, hasKeyring, type AccountReads } from "./github-api";
import type { GithubSetup } from "./github-setup";

/**
 * Signing in to GitHub from Settings (invariant 1304, docs/prs.md#signing-in-from-settings): runs
 * `gh auth login --web` on a person's press and passes on its one-time code. gh asks GitHub, keeps the token and is
 * what every read uses afterwards; the token never comes here. A login that works is never touched: gh starts only
 * once there is no login, or GitHub refused every one there is.
 */

/** A look at the login is good for this long: each asks GitHub who the login is. */
export const LOOK_AGAIN_MS = 60_000;
/** The tick stays on the page this long after a sign-in. */
export const DONE_MS = 10 * 60_000;
/** gh stops by itself when the code runs out; this much later it is stopped. */
const GRACE_MS = 30_000;
/** gh says the code within a second or two; without one by then, it never will. */
const CODE_WAIT_MS = 30_000;

type Child = { stdout: NodeJS.ReadableStream | null; stderr: NodeJS.ReadableStream | null; kill(): unknown; on(event: "error", fn: (e: Error) => void): unknown; on(event: "close", fn: (code: number | null) => void): unknown };
type Deps = {
  setup: Pick<GithubSetup, "current" | "check" | "binary">;
  api: Pick<AccountReads, "accounts" | "restAs" | "forget">;
  /** This computer's name, when Follow-up knows several. */
  computer?: () => string | null;
  /** GitHub just came on: read the PRs now. */
  onSignedIn?: () => void;
  env?: NodeJS.ProcessEnv;
  /** Whether gh, run from here, can reach the computer's keyring. */
  keyring?: () => boolean;
  now?: () => number;
  start?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => Child;
  /** gh's host; a test signs in to its own. */
  host?: string;
};
const step = (state: GithubStep["state"], more: Partial<Omit<GithubStep, "state">> = {}): GithubStep => ({ state, code: null, minutes: null, login: null, why: null, ...more });

/** gh's last line when it stopped for a reason of its own, without anything that looks like a code or a token. */
export function ghWhy(said: string): string | null {
  const line = said.split("\n").map(l => l.trim()).filter(l => l && !/one-time code|Open this URL|Press Enter/i.test(l)).at(-1);
  return line ? line.replace(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b|\b(?:gh[a-z]_|github_pat_)\w+|\b[0-9a-f]{40}\b/g, "…").slice(0, 200) : null;
}
/** How a sign-in that gh gave up on ended, from its words (gh 2.100.0). */
export function ghEnded(said: string): GithubStep {
  if (/access_denied/i.test(said)) return step("denied");
  if (/context deadline exceeded|expired_token|code (has )?expired/i.test(said) && /one-time code/i.test(said)) return step("expired");
  if (/dial tcp|no such host|connection refused|network is unreachable|TLS handshake|i\/o timeout|error connecting/i.test(said)) return step("offline");
  return step("failed", { why: ghWhy(said) });
}

export class GithubSignIn {
  private now: () => number;
  private env: NodeJS.ProcessEnv;
  private step: GithubStep | null = null;
  private until = 0;
  private doneAt = 0;
  private child: Child | null = null;
  /** Counts presses and stops: a press that was cancelled while gh was still being asked starts nothing. */
  private turn = 0;
  private looked: { at: number; login: Promise<GithubLogin> } | null = null;
  /** What the last look said; null until the first one ends. */
  private known: GithubLogin | null = null;
  private names: string[] = [];
  private checking: Promise<void> | null = null;
  constructor(private d: Deps) { this.now = d.now ?? Date.now; this.env = d.env ?? process.env; }

  /** `on` unless there is no login at all, GitHub refused each one, or gh gave no token (a locked keyring) and no other works. No answer from GitHub is not a refusal, nor is a missing token. */
  private async ask(): Promise<GithubLogin> {
    const state = await this.d.setup.current();
    if (!state.on) return state.off;
    const ask = async (account: string | null): Promise<"on" | "refused" | "no-token"> => {
      try { await this.d.api.restAs(account, "user"); return "on"; } catch (error) {
        if (isGithubOff(error)) throw error;
        return !(error instanceof GithubAuthError) ? "on" : error.noToken ? "no-token" : "refused";
      }
    };
    const active = await ask(null);
    // gh gave no token because it was signed out meanwhile: the read had the setup look again, so this says so now.
    const since = await this.d.setup.current();
    if (!since.on) return since.off;
    if (active === "on") { this.names = state.explicit ? [] : await this.d.api.accounts().catch(() => this.names); return "on"; }
    if (state.explicit) return "variable";
    // gh's active account doesn't work; any other one that does is a login too (invariant 394). Asked together: a gh that is stuck takes its whole time limit for each.
    const accounts = await this.d.api.accounts().catch(() => null);
    if (!accounts) return active === "no-token" ? active : "on";
    const said = [active, ...await Promise.all(accounts.map(ask))];
    if (said.includes("on")) { this.names = accounts; return "on"; }
    return said.includes("no-token") ? "no-token" : "refused";
  }
  private login(fresh = false): Promise<GithubLogin> {
    if (!this.looked || fresh || cacheAge(this.now(), this.looked.at) >= LOOK_AGAIN_MS) {
      const login = this.ask().catch((error: unknown): GithubLogin => error instanceof GithubOffError ? error.off : "on");
      const look = this.looked = { at: this.now(), login };
      // While GitHub is off a look is only a few stats: ask each time, so a gh installed or signed in elsewhere shows by itself (GithubSetup's LOOK_MS).
      void login.then(l => { if (this.looked !== look) return; this.known = l; if (l === "missing" || l === "signed-out") this.looked = null; });
    }
    return this.looked.login;
  }
  /** What is known now, without waiting on gh or GitHub (tests/rpc-ack.test.ts); a look that is due runs behind it. */
  view(): GithubSignInView {
    void this.login();
    const login = this.known;
    if (this.step?.state === "done" && (login !== "on" || cacheAge(this.now(), this.doneAt) >= DONE_MS)) this.step = null;
    const left = this.until - this.now();
    const now = this.step?.state === "code" ? { ...this.step, minutes: Math.max(1, Math.ceil(left / 60_000)) } : this.step;
    return { login, looking: login === null || this.checking !== null, computer: this.d.computer?.() ?? null, keyring: (this.d.keyring ?? (() => hasKeyring(this.env)))(), accounts: login === "on" ? this.names : [], step: now };
  }
  /** Check again: asks gh and GitHub now; the answer says `looking` until they said. */
  check(): GithubSignInView {
    const run = this.checking = this.d.setup.check().then(() => this.login(true)).then(() => undefined, () => undefined)
      .finally(() => { if (this.checking === run) this.checking = null; });
    return this.view();
  }
  /** Sign in: starts gh, unless a login works, gh can't, or one is under way. The code, or why there is none, comes in a later view. */
  start(): GithubSignInView {
    if (!this.child && this.step?.state !== "starting") {
      const turn = ++this.turn; this.step = step("starting");
      void this.begin(turn).catch((error: unknown) => { if (turn === this.turn) this.step = step("failed", { why: ghWhy(error instanceof Error ? error.message : String(error)) }); });
    }
    return this.view();
  }
  private async begin(turn: number): Promise<void> {
    await this.d.setup.check();
    const login = await this.login(true), bin = this.d.setup.binary();
    if (turn !== this.turn) return; // cancelled meanwhile
    if (!bin || login !== "signed-out" && login !== "refused") { this.step = null; return; }
    // The environment gh's reads run in (server/github-api.ts), so the login lands where they look. No --git-protocol:
    // gh then leaves git's settings alone.
    const { GH_TOKEN: _a, GITHUB_TOKEN: _b, ...rest } = this.env;
    const env = { ...rest, DBUS_SESSION_BUS_ADDRESS: rest.DBUS_SESSION_BUS_ADDRESS || DEAD_BUS, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" };
    const run = this.d.start ?? ((b, args, e) => spawn(b, args, { env: e, stdio: ["ignore", "pipe", "pipe"] }));
    const child = this.child = run(bin, ["auth", "login", "--hostname", this.d.host ?? "github.com", "--web"], env);
    let said = "", timer = setTimeout(() => child.kill(), CODE_WAIT_MS); timer.unref();
    const hear = (chunk: unknown) => {
      said = (said + String(chunk)).slice(-8_192);
      const code = this.child === child && this.step?.state === "starting" ? /one-time code: *([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(said)?.[1] : null;
      if (!code) return;
      this.until = this.now() + GITHUB_CODE_MS; this.step = step("code", { code });
      clearTimeout(timer); timer = setTimeout(() => child.kill(), GITHUB_CODE_MS + GRACE_MS); timer.unref();
    };
    child.stdout?.on("data", hear); child.stderr?.on("data", hear);
    const end = async (ended: GithubStep) => {
      clearTimeout(timer);
      if (this.child !== child) return; // cancelled: the page has moved on
      if (ended.state === "done") {
        this.d.api.forget?.();
        await this.d.setup.check().catch(() => undefined);
        await this.login(true); this.doneAt = this.now();
        if (this.child !== child) return;
      }
      this.child = null; this.step = ended;
      if (ended.state === "done") this.d.onSignedIn?.();
    };
    child.on("error", error => void end(step("failed", { why: ghWhy(error.message) })));
    child.on("close", code => void end(code === 0 ? step("done", { login: /Logged in as (\S+)/.exec(said)?.[1] ?? null })
      : this.step?.state === "code" && this.now() >= this.until ? step("expired") : ghEnded(said)));
  }
  /** Cancel: stops gh and forgets the code. */
  cancel(): GithubSignInView { this.stop(); return this.view(); }
  stop(): void { this.turn++; const child = this.child; this.child = null; this.step = null; child?.kill(); }
}
