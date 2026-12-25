import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { ghAccounts, ghEnv } from "./github-api";
import { writeAtomic } from "./write-behind";

/**
 * GitHub accounts only Follow-up uses (invariant 1404, docs/prs.md#another-account). Each is signed in with the
 * computer's own gh, in a gh folder of Follow-up's (`gh/<login>/`), and never joins the computer's gh. gh keeps the token
 * with its normal storage and hands it out when asked; it is never written down here.
 *
 * gh's keyring has one entry every gh folder shares: the active account's token, which gh extensions read. A sign-in or
 * a sign-out in our folder changes it, so after each one the computer's gh is switched to the account active there right
 * then, which writes the entry back. A note on disk (`gh/put-back.json`) from before the change until that switch worked
 * makes the next start do it when the worker was stopped in between.
 */

/** From 2.75.0 plain `gh auth token` asks for the active account by name, so a sign-in here never shows in it. */
export const GH_LEAST = [2, 75] as const;
export type AddAccount = "ok" | "old";
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const FRESH = ".new-", NOTE = "put-back.json";
type Said = { ok: boolean; out: string; /** gh ran and said no; false when it couldn't run or never answered. */ ran: boolean };
type Run = (bin: string, args: string[], env: NodeJS.ProcessEnv) => Promise<Said>;
const defaultRun: Run = (bin, args, env) => new Promise(done => execFile(bin, args, { env, timeout: 15_000 }, (error, stdout, stderr) =>
  done({ ok: !error, out: `${stdout ?? ""}${stderr ?? ""}`, ran: !error || typeof error.code === "number" })));
type Deps = { dir: string; binary: () => string | null; env?: NodeJS.ProcessEnv; run?: Run; /** gh's host; a test has its own. */ host?: string };
export type Opened = { env: NodeJS.ProcessEnv; /** Ends it: `keep` the account gh signed in to, or drop it. */ close: (keep: boolean) => Promise<{ login: string | null; already: boolean }> };

export class GithubAccounts {
  private env: NodeJS.ProcessEnv;
  private host: string;
  private run: Run;
  private logins = new Set<string>();
  /** The computer's gh couldn't be put back: the account it should have. */
  private failed: string | null = null;
  /** Sign-ins under way: the note stays until the last one ends. */
  private pending = 0;
  private count = 0;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private d: Deps) {
    this.env = d.env ?? process.env; this.host = d.host ?? "github.com"; this.run = d.run ?? defaultRun;
    for (const name of this.names()) if (LOGIN.test(name)) this.logins.add(name);
  }
  private get root() { return join(this.d.dir, "gh"); }
  private names(): string[] { try { return readdirSync(this.root, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } }
  /** gh in the computer's own folder, or in one of ours. */
  private gh(args: string[], folder?: string): Promise<Said> {
    const bin = this.d.binary(); if (!bin) return Promise.resolve({ ok: false, out: "", ran: false });
    const env = ghEnv(this.env);
    return this.run(bin, args, folder ? { ...env, GH_CONFIG_DIR: folder } : env);
  }
  /** One change at a time: each reads the account active on the computer and writes it back. */
  private next<T>(work: () => Promise<T>): Promise<T> { const turn = this.queue.then(work, work); this.queue = turn.catch(() => undefined); return turn; }
  /** The account a folder's gh has active, from gh's own settings, nobody asked; null: none; undefined: gh gave no answer. */
  private async active(folder?: string): Promise<string | null | undefined> {
    const said = await this.gh(["config", "get", "user", "--host", this.host], folder), login = said.out.trim();
    return said.ok ? LOGIN.test(login) ? login : null : said.ran ? null : undefined;
  }
  /** The computer's own accounts; null when gh didn't say. */
  private async own(): Promise<string[] | null> {
    const list = ghAccounts((await this.gh(["auth", "status", "--hostname", this.host])).out);
    return list.length ? list : await this.active() === null ? [] : null;
  }

  /** Follow-up's own accounts, by name. */
  list(): string[] { return [...this.logins].sort((a, b) => a.localeCompare(b)); }
  /** The gh folder that keeps this account; null for one that isn't ours. */
  folder(login: string): string | null { return this.logins.has(login) ? join(this.root, login) : null; }
  /** The command that puts the computer's gh back, while Follow-up couldn't. */
  command(): string | null { return this.failed === null ? null : `gh auth switch --hostname ${this.host} --user ${this.failed}`; }
  /** Whether another account can be added: not with a token set for Paseo (null), not before gh is new enough. */
  async can(): Promise<AddAccount | null> {
    if (this.env.GH_TOKEN || this.env.GITHUB_TOKEN) return null;
    const said = /gh version (\d+)\.(\d+)/.exec((await this.gh(["--version"])).out);
    if (!said) return null;
    const [major, minor] = [Number(said[1]), Number(said[2])];
    return major > GH_LEAST[0] || major === GH_LEAST[0] && minor >= GH_LEAST[1] ? "ok" : "old";
  }

  private async note(was: string | null): Promise<void> { await mkdir(this.root, { recursive: true, mode: 0o700 }); await writeAtomic(join(this.root, NOTE), JSON.stringify({ was })); }
  private noted(): { was: string | null } | null {
    try { const { was } = JSON.parse(readFileSync(join(this.root, NOTE), "utf8")) as { was?: unknown }; return { was: typeof was === "string" && LOGIN.test(was) ? was : null }; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : { was: null }; }
  }
  /** Writes the keyring's shared entry back: the account active on the computer now, not the one from before. */
  private async putBack(): Promise<void> {
    const active = await this.active();
    const ok = active === null || !!active && (await this.gh(["auth", "switch", "--hostname", this.host, "--user", active])).ok;
    if (!ok) { this.failed = active ?? this.noted()?.was ?? this.failed; return; }
    this.failed = null;
    if (!this.pending) await rm(join(this.root, NOTE), { force: true });
  }
  /** Signs a folder's account out of gh's storage and drops the folder. An account the computer has too keeps its login there. */
  private async drop(folder: string, login: string | null, own: string[]): Promise<void> {
    if (login && !own.includes(login)) {
      const out = await this.gh(["auth", "logout", "--hostname", this.host, "--user", login], folder);
      if (!out.ok && await this.active(folder) !== null) throw new Error(`gh couldn't sign ${login} out. Try again.`);
    }
    await rm(folder, { recursive: true, force: true });
  }

  /** Opens an empty gh folder for a sign-in. Nothing starts unless the computer's own account can be written back after. */
  open(): Promise<Opened | "old" | "no-token"> {
    return this.next(async () => {
      const can = await this.can();
      if (can !== "ok") return can === "old" ? "old" : "no-token";
      const was = await this.active();
      if (!was || !(await this.gh(["auth", "token", "--hostname", this.host, "--user", was])).ok) return "no-token";
      await this.note(was);
      const folder = join(this.root, `${FRESH}${process.pid}-${++this.count}`);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      this.pending++;
      let ended: Promise<{ login: string | null; already: boolean }> | null = null;
      return { env: { ...ghEnv(this.env), GH_CONFIG_DIR: folder }, close: keep => ended ??= this.next(async () => {
        this.pending--;
        try { return await this.settle(folder, keep); } finally { await this.putBack(); }
      }) };
    });
  }
  /** What a sign-in left in its folder: the account moves to its own, unless the computer has it already or nobody wants it. */
  private async settle(folder: string, keep: boolean): Promise<{ login: string | null; already: boolean }> {
    const login = await this.active(folder) ?? null;
    if (!login) { await rm(folder, { recursive: true, force: true }); return { login: null, already: false }; }
    const own = await this.own() ?? await this.own();
    // Signed in again over one we have: gh's storage holds the new login, so only the old folder goes.
    if (!keep) { await this.drop(folder, login, [...own ?? [login], ...this.logins]); return { login: null, already: false }; }
    if (own?.includes(login)) { await rm(folder, { recursive: true, force: true }); return { login, already: true }; }
    const home = join(this.root, login);
    await rm(home, { recursive: true, force: true }); await rename(folder, home);
    this.logins.add(login);
    return { login, already: false };
  }
  /** Removes one of ours. The computer's gh keeps its own login of the same account. */
  remove(login: string): Promise<void> {
    return this.next(async () => {
      const folder = this.folder(login); if (!folder) return;
      const own = await this.own(); if (!own) throw new Error("The GitHub CLI didn't answer, so nothing was removed. Try again.");
      await this.note(await this.active() ?? null);
      try { await this.drop(folder, login, own); this.logins.delete(login); } finally { await this.putBack(); }
    });
  }
  /** Puts the computer's gh back when it is still owed: a worker stopped half way, or a switch that failed. */
  restore(): Promise<void> {
    return this.next(async () => {
      if (!this.noted() || this.pending) return;
      // A sign-in GitHub had already said yes to is kept; one it hadn't leaves an empty folder.
      for (const name of this.names()) if (name.startsWith(FRESH)) await this.settle(join(this.root, name), true).catch(() => undefined);
      await this.putBack();
    });
  }
}
