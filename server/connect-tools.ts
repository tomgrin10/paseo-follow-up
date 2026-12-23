import type { BriefSource, SourcesChange, SourcesView } from "../shared/brief-sources";
import { answers, canTry, CONNECT_WAIT_MS, connectRows, NAMED_SERVICES, serverFor, toTry, type ConnectService, type ConnectView, type ConnectWait, type ConnectWay, type Tested } from "../shared/connect-tools";
import { cacheAge } from "../shared/cache-age";
import { PROXY_SERVICES, type McpProxy } from "./mcp-proxy";

/**
 * The connect card's worker side (shared/connect-tools.ts, docs/morning-brief.md#setup-by-conversation). It opens and
 * adds nothing: Connect only records that the developer went to claude.ai, and while a card is on screen each read of
 * it may look again at what the agents have (`LOOK_MS` apart). A server that turned up is tested with one read; when it
 * answers it is turned on (the developer's press asked for exactly that) and the row is green. With no card on screen
 * nothing looks, and a wait ends after `CONNECT_WAIT_MS`.
 */

/** While a row waits, what the agents have is asked again at most this often (each ask health-checks every server). */
export const LOOK_MS = 10_000;
/** A card opened or looked at again asks again only after this. */
export const REOPEN_LOOK_MS = 30_000;

export type ConnectToolsDeps = {
  sources: { view(): Promise<SourcesView>; check(opts: { list: "none"; renew?: boolean }): Promise<void>; set(change: SourcesChange): Promise<SourcesView> };
  test(server: string): Promise<{ ok: boolean; line: string }>;
  tested(): Promise<Tested>;
  /** Whether Claude Code is here and signed in with a claude.ai account: only then does it get claude.ai's connectors. */
  claude(): Promise<boolean>;
  /** A row turned green from the developer's press: the Assistant goes on when its setup is running. */
  onConnected?: (service: ConnectService, server: string, line: string) => void;
  onChange?: () => void;
  /** Connecting through the MCP Proxy plugin (server/mcp-proxy.ts). */
  mcpProxy?: Pick<McpProxy, "look" | "install" | "connect" | "signIn" | "finish" | "cancel">;
  now?: () => number;
};
type Wait = ConnectWait & { before: ReadonlySet<string>; tried: Set<string>; /** Its sign-in runs in MCP Proxy. */ proxied?: boolean; /** Signed in there: looked at once right away, then as any wait. */ signedIn?: boolean };
const oneLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0].replace(/\s+/g, " ").slice(0, 200);

export class ConnectTools {
  private waits = new Map<ConnectService, Wait>();
  private claude: boolean | null = null;
  private lookedAt = 0;
  private looking: Promise<void> | null = null;
  /** The developer chose MCP Proxy on the card: the same in the chat and in Settings. */
  private chosen = false;
  constructor(private d: ConnectToolsDeps) {}
  private now() { return this.d.now?.() ?? Date.now(); }

  private way(view: SourcesView): ConnectWay | null {
    // Behind an MCP endpoint or mcpproxy Follow-up reads that one's servers, so a claude.ai connection would never show.
    return view.host === "http" || view.host === "mcpproxy" ? "proxy" : this.claude === null || view.host == null ? null : this.claude ? "claude" : "none";
  }

  /** The card's rows at once, from what is known; `look` (the card opened, or came back into view) asks again. */
  async view(opts: { look?: boolean } = {}): Promise<ConnectView> {
    for (const [service, w] of this.waits) if (!w.testing && cacheAge(this.now(), w.since) > CONNECT_WAIT_MS) this.waits.delete(service);
    const waiting = [...this.waits.values()].some(w => !w.error && !w.testing);
    const age = this.lookedAt ? cacheAge(this.now(), this.lookedAt) : Infinity;
    if ((opts.look && age > REOPEN_LOOK_MS) || (waiting && age > LOOK_MS)) this.look();
    await this.followSignIns();
    const [view, tested, proxy] = await Promise.all([this.d.sources.view(), this.d.tested(), this.d.mcpProxy?.look().catch(() => null) ?? null]);
    const mcpProxy = proxy?.offer ?? null;
    const way = this.way(view);
    // Without claude.ai connections MCP Proxy is the way there is, so the card opens on it.
    const through = !!mcpProxy && way !== null && (this.chosen || way !== "claude");
    const proxied = new Set(through && mcpProxy.state === "ready" ? Object.keys(PROXY_SERVICES) as ConnectService[] : []);
    return { way, looking: !!this.looking || !!proxy?.looking, rows: connectRows({ sources: view.sources, tested, waits: Object.fromEntries(this.waits), way, proxied }), mcpProxy, through };
  }

  /** "Connect through MCP Proxy instead", and the way back. */
  async choose(mcpProxy: boolean): Promise<ConnectView> { this.chosen = mcpProxy; return this.view(); }
  /** MCP Proxy's one-click install: the card then shows what connects through it. */
  async install(): Promise<ConnectView> {
    if (!this.d.mcpProxy) throw new Error("This Paseo can't install plugins for Follow-up.");
    this.chosen = true;
    await this.d.mcpProxy.install();
    return this.view();
  }

  /** A sign-in in MCP Proxy that ended, in whichever browser: signed in is looked at now, not at the next look. */
  private async followSignIns(): Promise<void> {
    for (const [service, w] of this.waits) {
      if (!w.proxied || w.error || w.testing || w.signedIn || this.looking) continue;
      const s = await this.d.mcpProxy?.signIn(service);
      if (this.waits.get(service) !== w || !s) continue;
      if (s.state === "connected") { w.signedIn = true; this.look(); }
      else if (s.state === "failed") w.error = { server: null, line: s.line };
      else if (s.state === "cancelled") this.waits.delete(service);
    }
  }

  /**
   * Connect, Use it and Try again. A server that is there already is tested now; else the row waits for what the developer
   * connects on claude.ai (the card opened the page in the press).
   */
  async start(service: ConnectService): Promise<ConnectView> {
    const view = await this.d.sources.view();
    const there = service === "other" ? null : serverFor(service, view.sources);
    const failed = this.waits.get(service)?.error?.server;
    const server = there && canTry(there) ? there.server : failed && view.sources.some(s => s.server === failed && canTry(s)) ? failed : null;
    const before = new Set(view.sources.filter(canTry).map(s => s.server!));
    if (!server && PROXY_SERVICES[service] && (await this.view()).rows.some(r => r.service === service && r.by === "mcp-proxy")) {
      const url = await this.d.mcpProxy!.connect(service);
      // Signed in there before: nothing to open, only to read.
      this.waits.set(service, { since: this.now(), testing: null, error: null, url, before, tried: new Set(), proxied: true, signedIn: !url });
      if (!url) this.look();
      return this.view();
    }
    if (!server && this.way(view) !== "claude") throw new Error("Connecting on claude.ai needs Claude Code signed in with a claude.ai account on this machine.");
    const wait: Wait = { since: this.now(), testing: null, error: null, before, tried: new Set() };
    this.waits.set(service, wait);
    if (server) void this.tryServer(service, wait, server, true);
    // The first look for a new wait comes after a moment on claude.ai, not from the press itself.
    else this.lookedAt = this.now();
    return this.view();
  }

  /** The last page's address, pasted under the row that waits: MCP Proxy finishes the sign-in, and the row is looked at now. */
  async finish(service: ConnectService, address: string): Promise<ConnectView> {
    const w = this.waits.get(service);
    if (!w?.proxied || w.error || !this.d.mcpProxy) throw new Error("This sign-in is over. Press Connect to start again.");
    if (!w.signedIn && w.url) await this.d.mcpProxy.finish(service, w.url, address);
    return this.view();
  }

  /** Cancel: the row offers Connect again. What was connected on claude.ai meanwhile stays there. */
  async cancel(service: ConnectService): Promise<ConnectView> {
    if (this.waits.get(service)?.proxied) await this.d.mcpProxy?.cancel(service);
    this.waits.delete(service);
    return this.view();
  }

  private look(): void {
    if (this.looking) return;
    this.lookedAt = this.now();
    const run = (async () => {
      this.claude = await this.d.claude().catch(() => this.claude ?? false);
      await this.d.sources.check({ list: "none", renew: true });
      // One row at a time: the named ones first, so a server that fits one of them isn't taken as "something else".
      for (const service of [...NAMED_SERVICES, "other"] as const satisfies readonly ConnectService[]) {
        const w = this.waits.get(service);
        if (!w || w.error || w.testing) continue;
        for (const server of toTry(service, (await this.d.sources.view()).sources, w.before, w.tried)) {
          if (this.waits.get(service) !== w || await this.tryServer(service, w, server)) break;
        }
      }
    })().catch(() => undefined).finally(() => { if (this.looking === run) this.looking = null; this.lookedAt = this.now(); this.d.onChange?.(); });
    this.looking = run;
  }

  /** One test read of a server for a row; true when it is what the row asked for and is on now. */
  private async tryServer(service: ConnectService, w: Wait, server: string, direct = false): Promise<boolean> {
    w.tried.add(server); w.testing = server; this.d.onChange?.();
    try {
      const r = await this.d.test(server);
      if (this.waits.get(service) !== w) return false; // cancelled meanwhile
      const found: BriefSource | undefined = (await this.d.sources.view()).sources.find(s => s.server === server);
      if (answers(service, found) && r.ok) {
        await this.d.sources.set({ on: { [found!.id]: true } });
        this.waits.delete(service);
        this.d.onConnected?.(service, server, r.line);
        return true;
      }
      // It is the one (or looks like it and wouldn't list its tools): the row says why. Anything else that turned up
      // isn't this row's: a waiting row keeps waiting, and a press on that very server goes back to Connect.
      if (answers(service, found) || (service !== "other" && found?.kind === "skipped" && serverFor(service, [found]))) w.error = { server, line: r.line };
      else if (direct) this.waits.delete(service);
      return false;
    } catch (e) { w.error = { server, line: oneLine(e) }; return false; }
    finally { w.testing = null; this.d.onChange?.(); }
  }

  /** Settle (tests): every look and test that is running. */
  async settled(): Promise<void> { while (this.looking || [...this.waits.values()].some(w => w.testing)) await (this.looking ?? new Promise(r => setTimeout(r, 5))); }
}
