import { spawn } from "node:child_process";
import { cacheAge } from "../shared/cache-age";
import { GithubOffError, isGithubOff } from "../shared/github-setup";
import { GITHUB_CODE_MS, type GithubLogin, type GithubSignInView, type GithubStep } from "../shared/github-signin";
import { GithubAuthError, ghEnv, type AccountReads } from "./github-api";
import type { GithubSetup } from "./github-setup";
import type { AddAccount, GithubAccounts, Opened } from "./github-accounts";

/**
 * Signing in to GitHub from Settings (invariant 1304, docs/prs.md#signing-in-from-settings): runs
 * `gh auth login --web` on a person's press and passes on its one-time code. gh asks GitHub, keeps the token and is
 * what every read uses afterwards; the token never comes here. A login that works is never touched: gh starts only
 * once there is no login, or GitHub refused every one there is. Another account is added beside it for Follow-up alone
 * (server/github-accounts.ts).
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
  /** The accounts only Follow-up uses. */
  added?: Pick<GithubAccounts, "list" | "can" | "command" | "open" | "remove" | "restore"> | null;
  /** This computer's name, when Follow-up knows several. */
  computer?: () => string | null;
  /** GitHub just came on: read the PRs now. */
  onSignedIn?: () => void;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  start?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => Child;
  /** gh's host; a test signs in to its own. */
  host?: string;
};
const step = (state: GithubStep["state"], more: Partial<Omit<GithubStep, "state">> = {}): GithubStep => ({ state, add: false, code: null, minutes: null, login: null, why: null, ...more });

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
  private lost = new Set<string>();
  private canAdd: AddAccount | null = null;
  private checking: Promise<void> | null = null;
  constructor(private d: Deps) { this.now = d.now ?? Date.now; this.env = d.env ?? process.env; }

  /** `on` unless there is no login at all, or GitHub refused each one. No answer from GitHub is not a refusal. */
  private async ask(): Promise<GithubLogin> {
    const state = await this.d.setup.current();
    if (!state.on) return state.off;
    const refused = async (account: string | null) => {
      try { await this.d.api.restAs(account, "user"); return false; } catch (error) {
        if (isGithubOff(error)) throw error;
        return error instanceof GithubAuthError;
      }
    };
    if (!await refused(null)) { this.names = state.explicit ? [] : await this.d.api.accounts().catch(() => this.names); return "on"; }
    if (state.explicit) return "variable";
    // gh's active account doesn't work; any other one that does is a login too (invariant 394).
    const accounts = await this.d.api.accounts().catch(() => null);
    if (!accounts) return "on";
    this.names = accounts;
    for (const account of accounts) if (!await refused(account)) return "on";
    return "refused";
  }
  /** What only the section draws: whether another account can be added, and which of Follow-up's own GitHub refuses. */
  private async askAdded(login: GithubLogin): Promise<GithubLogin> {
    const { added, api } = this.d; if (!added || login !== "on") { this.canAdd = null; return login; }
    this.canAdd = await added.can();
    const lost = new Set<string>();
    for (const account of added.list()) await api.restAs(account, "user").catch((error: unknown) => { if (error instanceof GithubAuthError) lost.add(account); });
    this.lost = lost;
    return login;
  }
  private login(fresh = false): Promise<GithubLogin> {
    if (!this.looked || fresh || cacheAge(this.now(), this.looked.at) >= LOOK_AGAIN_MS) {
      const login = this.ask().catch((error: unknown): GithubLogin => error instanceof GithubOffError ? error.off : "on").then(l => this.askAdded(l).catch(() => l));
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
    const old = cacheAge(this.now(), this.doneAt) >= DONE_MS, ended = !!this.step && this.step.state !== "starting" && this.step.state !== "code";
    if (ended && (this.step!.add || this.step!.state === "done") && (login !== "on" || old)) this.step = null;
    const left = this.until - this.now();
    const now = this.step?.state === "code" ? { ...this.step, minutes: Math.max(1, Math.ceil(left / 60_000)) } : this.step;
    const mine = login === "on" ? this.d.added?.list() ?? [] : [];
    return { login, looking: login === null || this.checking !== null, computer: this.d.computer?.() ?? null, accounts: login === "on" ? this.names.filter(n => !mine.includes(n)) : [],
      added: mine.map(a => ({ login: a, lost: this.lost.has(a) })), canAdd: login === "on" ? this.canAdd : null, putBack: this.d.added?.command() ?? null, step: now };
  }
  /** Check again: asks gh and GitHub now; the answer says `looking` until they said. */
  check(): GithubSignInView {
    const run = this.checking = this.d.setup.check().then(() => this.login(true)).then(() => undefined, () => undefined)
      .finally(() => { if (this.checking === run) this.checking = null; });
    return this.view();
  }
  /** Sign in: starts gh, unless a login works, gh can't, or one is under way. The code, or why there is none, comes in a later view. */
  start(): GithubSignInView { return this.press(false); }
  /** Add another: the same sign-in, in a gh folder of Follow-up's own, so the computer's gh keeps its accounts. */
  add(): GithubSignInView { return this.press(true); }
  /** Removes an account only Follow-up uses. */
  async remove(login: string): Promise<GithubSignInView> { await this.d.added?.remove(login); this.changed(); return this.view(); }
  /** Tries again to put the computer's gh back to its own account. */
  async restore(): Promise<GithubSignInView> { await this.d.added?.restore(); return this.view(); }
  private changed(): void { this.d.api.forget?.(); this.lost.clear(); this.looked = null; this.d.onSignedIn?.(); }
  private press(add: boolean): GithubSignInView {
    if (!this.child && this.step?.state !== "starting") {
      const turn = ++this.turn; this.step = step("starting", { add });
      void (add ? this.beginAdd(turn) : this.begin(turn)).catch((error: unknown) => { if (turn === this.turn) this.doneAt = this.now(), this.step = step("failed", { add, why: ghWhy(error instanceof Error ? error.message : String(error)) }); });
    }
    return this.view();
  }
  private async begin(turn: number): Promise<void> {
    await this.d.setup.check();
    const login = await this.login(true), bin = this.d.setup.binary();
    if (turn !== this.turn) return; // cancelled meanwhile
    if (!bin || login !== "signed-out" && login !== "refused") { this.step = null; return; }
    // The environment gh's reads run in (server/github-api.ts), so the login lands where they look.
    this.signIn(bin, ghEnv(this.env), null);
  }
  private async beginAdd(turn: number): Promise<void> {
    const login = await this.login(true), bin = this.d.setup.binary();
    if (turn !== this.turn) return; // cancelled meanwhile
    if (!bin || !this.d.added || login !== "on") { this.step = null; return; }
    const opened = await this.d.added.open();
    if (typeof opened === "string") { if (turn === this.turn) { this.step = step(opened, { add: true }); this.doneAt = this.now(); } return; }
    if (turn !== this.turn) { await opened.close(false); return; }
    this.signIn(bin, opened.env, opened);
  }
  /** Runs gh's sign-in in `login`'s environment. No --git-protocol: gh then leaves git's settings alone. */
  private signIn(bin: string, login: NodeJS.ProcessEnv, opened: Opened | null): void {
    const env = { ...login, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }, add = !!opened;
    const run = this.d.start ?? ((b, args, e) => spawn(b, args, { env: e, stdio: ["ignore", "pipe", "pipe"] }));
    const child = this.child = run(bin, ["auth", "login", "--hostname", this.d.host ?? "github.com", "--web"], env);
    let said = "", timer = setTimeout(() => child.kill(), CODE_WAIT_MS); timer.unref();
    const hear = (chunk: unknown) => {
      said = (said + String(chunk)).slice(-8_192);
      const code = this.child === child && this.step?.state === "starting" ? /one-time code: *([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(said)?.[1] : null;
      if (!code) return;
      this.until = this.now() + GITHUB_CODE_MS; this.step = step("code", { code, add });
      clearTimeout(timer); timer = setTimeout(() => child.kill(), GITHUB_CODE_MS + GRACE_MS); timer.unref();
    };
    child.stdout?.on("data", hear); child.stderr?.on("data", hear);
    const end = async (ended: GithubStep) => {
      clearTimeout(timer);
      const dropped = () => this.child !== child; // cancelled: the page has moved on
      if (opened) {
        // The worker stopping leaves it to the next start (GithubAccounts.restore), which has the time.
        if (this.stopped) return;
        const kept = await opened.close(!dropped() && ended.state === "done").catch((error: unknown) => { ended = step("failed", { why: ghWhy(error instanceof Error ? error.message : String(error)) }); return null; });
        if (ended.state === "done") ended = kept?.login ? step(kept.already ? "already" : "done", { login: kept.login }) : step("failed");
        ended.add = true;
      }
      if (dropped()) return;
      if (ended.state === "done") {
        this.d.api.forget?.();
        await this.d.setup.check().catch(() => undefined);
        await this.login(true); this.doneAt = this.now();
        if (dropped()) return;
      }
      this.child = null; this.step = ended; this.doneAt = this.now();
      if (ended.state === "done") this.d.onSignedIn?.();
    };
    child.on("error", error => void end(step("failed", { why: ghWhy(error.message) })));
    child.on("close", code => void end(code === 0 ? step("done", { login: /Logged in as (\S+)/.exec(said)?.[1] ?? null })
      : this.step?.state === "code" && this.now() >= this.until ? step("expired") : ghEnded(said)));
  }
  /** Cancel: stops gh and forgets the code. */
  cancel(): GithubSignInView { this.end(); return this.view(); }
  stop(): void { this.stopped = true; this.end(); }
  private stopped = false;
  private end(): void { this.turn++; const child = this.child; this.child = null; this.step = null; child?.kill(); }
}
