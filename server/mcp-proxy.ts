import { z } from "zod";
import type { McpEndpoint } from "../shared/http-mcp";
import type { ConnectService, McpProxyView } from "../shared/connect-tools";
import type { WorksWellView } from "../shared/works-well";
import type { CallPlugin } from "./call-plugin/index";
import type { ListedPlugin } from "./listed-plugin";

/**
 * Connecting a tool through the MCP Proxy plugin (connect-through-mcp-proxy, docs/morning-brief.md#setup-by-conversation),
 * so it works for every agent and not only for Claude. The developer's press adds the service's own MCP server to MCP
 * Proxy, unless it is there, and starts its sign-in; MCP Proxy keeps the sign-in and its tokens. Follow-up then reads it
 * through MCP Proxy's local endpoint, beside the servers it read before (`SourceDirectory.useLinked`), from the endpoint's
 * key file, never a key in a reply.
 *
 * Only a service whose server registers its own client is offered (Linear): Slack and Google need an app of the
 * developer's own first, so theirs stays on claude.ai. Everything goes through MCP Proxy's RPCs; an older MCP Proxy
 * without `mcp-proxy.endpoint` can't be read, so nothing is offered for it, and it is installed only when the version in
 * Paseo's list has that RPC.
 */

export const MCP_PROXY = "paseo-mcp-proxy";
const LISTED = "lerenn/mcp-proxy";
/** Where the listed version says it has the RPC Follow-up reads it by. */
const CONTRACT = { file: "shared/contracts.ts", has: '"mcp-proxy.endpoint"' } as const;
/** A server that signs in with no app of one's own, by the row it answers. FOLLOW_UP_LINEAR_MCP points harness daemons at a fake. */
export const PROXY_SERVICES: Readonly<Partial<Record<ConnectService, { name: string; title: string; url: string }>>> = {
  linear: { name: "linear", title: "Linear", url: process.env.FOLLOW_UP_LINEAR_MCP ?? "https://mcp.linear.app/mcp" },
};

const endpointReply = z.object({ url: z.string().optional(), keyFile: z.string().optional() });
const rowSchema = z.object({
  id: z.string(), scope: z.string(), status: z.string(), disabled: z.boolean(), signInFailure: z.string().optional(), signInCancelled: z.boolean().optional(),
  server: z.object({ name: z.string(), target: z.string(), displayName: z.string().optional(), groups: z.array(z.string()).optional() }),
});
type Row = z.infer<typeof rowSchema>;
const readReply = z.object({ rows: z.array(rowSchema) });
const changeReply = z.object({ url: z.string().optional() });

export type McpProxyDeps = {
  call: CallPlugin;
  worksWell: { view(fresh?: boolean): Promise<WorksWellView>; install(id: string): Promise<WorksWellView> };
  listed: Pick<ListedPlugin, "hasNow">;
  /** The workspace a sign-in's Paseo browser tab opens in. */
  tabIn?: () => Promise<string | null>;
  /** The endpoint Follow-up reads beside its usual host, and the one the developer set themselves (which serves alone). */
  linked: { read(): Promise<{ linked: McpEndpoint | null; endpoint: McpEndpoint | null }>; set(e: McpEndpoint): Promise<void> };
};
/** How a sign-in started here is going, by what MCP Proxy says about its server. */
export type SignInState = { state: "waiting" } | { state: "connected" } | { state: "cancelled" } | { state: "failed"; line: string };

const sameServer = (a: string, b: string) => { try { return new URL(a).host === new URL(b).host; } catch { return false; } };
const samePlace = (a: string, b: string) => { try { const x = new URL(a), y = new URL(b); return x.port === y.port && x.pathname === y.pathname && isLocal(x) && isLocal(y); } catch { return false; } };
const isLocal = (u: URL) => u.hostname === "127.0.0.1" || u.hostname === "localhost";

/** The address when it is where the sign-in page `open` sends the browser at its end, for that very sign-in; else null. */
export function endOf(open: string, address: string): string | null {
  try {
    const asked = new URL(open).searchParams, back = new URL(asked.get("redirect_uri") ?? "");
    const text = address.trim(); // a browser may leave http:// out of what it copies
    const at = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `${back.protocol}//${text}`);
    const state = asked.get("state");
    return !!state && at.origin === back.origin && at.pathname === back.pathname && at.searchParams.get("state") === state && (at.searchParams.has("code") || at.searchParams.has("error")) ? at.href : null;
  } catch { return null; }
}

export class McpProxy {
  constructor(private d: McpProxyDeps) {}

  /** One of MCP Proxy's RPCs; anything but an answer is an error in plain words. */
  private async ask<T>(method: string, input: unknown, reply: z.ZodType<T>): Promise<T> {
    const r = await this.d.call(MCP_PROXY, method, input, { timeoutMs: 20_000 });
    if (r.status === "absent") throw new Error(r.reason === "not-installed" ? "MCP Proxy isn't installed." : "This MCP Proxy is too old for this. Update it in Paseo's plugin settings.");
    if (r.status === "unknown") throw new Error(r.reason === "error" ? r.message.split("\n")[0].slice(0, 200) : "MCP Proxy didn't answer. Try again.");
    return reply.parse(r.value);
  }

  /** What the card offers: nothing (null), its one-click install, or connecting through it. Only asks; turns nothing on. */
  async view(): Promise<McpProxyView | null> { return (await this.look()).offer; }
  /**
   * The offer as far as it is known now. Reading Paseo's list never holds the card: `looking` says such a read runs, so
   * the card asks again and the option shows when it lands.
   */
  async look(): Promise<{ offer: McpProxyView | null; looking: boolean }> {
    const { plugins, checking } = await this.d.worksWell.view();
    const plugin = plugins.find(p => p.id === MCP_PROXY);
    const offer = (o: McpProxyView | null, looking = false) => ({ offer: o, looking });
    if (!plugin || plugin.state === "unknown") return offer(null, !!checking);
    if (plugin.state === "installing") return offer({ state: "installing", detail: null, tabIn: null });
    if (plugin.state === "absent") {
      const { has, busy } = this.d.listed.hasNow(LISTED, CONTRACT.file, CONTRACT.has);
      return offer(has === true ? { state: "install", detail: plugin.detail, tabIn: null } : null, busy);
    }
    const r = await this.d.call(MCP_PROXY, "mcp-proxy.endpoint", { start: false }, { timeoutMs: 5_000 });
    const at = r.status === "ok" ? endpointReply.safeParse(r.value) : null;
    if (!at?.success) return offer(null);
    // The developer's own endpoint serves alone: a tool added to MCP Proxy shows only when that endpoint is MCP Proxy's.
    const { endpoint } = await this.d.linked.read();
    return offer(endpoint && !(at.data.url && samePlace(endpoint.url, at.data.url)) ? null : { state: "ready", detail: null, tabIn: await this.d.tabIn?.().catch(() => null) ?? null });
  }

  async install(): Promise<void> {
    if ((await this.view())?.state !== "install") throw new Error("MCP Proxy can't be installed right now. Nothing was installed.");
    await this.d.worksWell.install(MCP_PROXY);
  }

  private async row(service: ConnectService): Promise<Row | null> {
    const s = PROXY_SERVICES[service];
    if (!s) return null;
    const { rows } = await this.ask("mcp-proxy.read", { scope: "" }, readReply);
    const mine = rows.filter(r => !r.scope && sameServer(r.server.target, s.url));
    return mine.find(r => !r.disabled && !r.server.groups) ?? mine[0] ?? null;
  }

  /**
   * The developer pressed Connect: the service's server is added to MCP Proxy if it isn't there, its endpoint is linked,
   * and its sign-in starts. Answers the page to open, or null when it is connected already.
   */
  async connect(service: ConnectService): Promise<string | null> {
    const s = PROXY_SERVICES[service];
    if (!s) throw new Error("MCP Proxy can't connect this one by itself yet.");
    let row = await this.row(service);
    // One server for a service: a second one would put it in front of agents the developer kept it from.
    if (row?.server.groups) throw new Error(`${s.title} is in MCP Proxy already, for one group of workspaces only, so Follow-up can't read it. Change who gets it on MCP Proxy's page.`);
    if (row?.disabled) throw new Error(`${s.title} is turned off in MCP Proxy. Turn it on there first.`);
    const at = await this.ask("mcp-proxy.endpoint", {}, endpointReply);
    if (!at.url || !at.keyFile) throw new Error("MCP Proxy didn't say where Follow-up can read it.");
    if (!row) {
      const names = new Set((await this.ask("mcp-proxy.read", { scope: "" }, readReply)).rows.map(r => r.server.name));
      const name = names.has(s.name) ? `${s.name}-mcp` : s.name;
      await this.ask("mcp-proxy.change", { action: "save", scope: "", name, server: { name, displayName: s.title, transport: "http", target: s.url, auth: "oauth" } }, changeReply);
      row = await this.row(service);
      if (!row) throw new Error(`MCP Proxy didn't keep ${s.title}.`);
    }
    const now = await this.d.linked.read();
    if (!now.endpoint && (now.linked?.url !== at.url || now.linked.keyFile !== at.keyFile)) await this.d.linked.set({ url: at.url, keyFile: at.keyFile, header: "Authorization" });
    if (row.status === "Connected") return null;
    const { url } = await this.ask("mcp-proxy.change", { action: "login", scope: "", name: row.server.name, id: row.id }, changeReply);
    if (!url) throw new Error("MCP Proxy started no sign-in.");
    return url;
  }

  /**
   * The address the browser's last page ended on, pasted by the person because that page couldn't reach this machine
   * (Paseo runs on another computer). It carries a one-time code: it goes to MCP Proxy and nowhere else, and no error
   * repeats it or what MCP Proxy said about it. `open` is the sign-in page of the sign-in that waits.
   */
  async finish(service: ConnectService, open: string, address: string): Promise<void> {
    const callback = endOf(open, address);
    if (!callback) throw new Error("That isn't the last page of this sign-in. Copy the address of the page that didn't load, all of it.");
    const row = await this.row(service);
    if (!row) throw new Error("It was removed from MCP Proxy.");
    const r = await this.d.call(MCP_PROXY, "mcp-proxy.change", { action: "finishLogin", scope: "", name: row.server.name, id: row.id, callback }, { timeoutMs: 30_000 });
    if (r.status === "ok") return;
    if (r.status === "unknown" && r.reason !== "error") throw new Error("MCP Proxy didn't answer. Try again.");
    // Refused by the service, or finished meanwhile: the row says so itself.
    if ((await this.signIn(service)).state !== "waiting") return;
    throw new Error("That address didn't finish the sign-in. Open the sign-in again and paste the new one.");
  }

  /** How the sign-in is going. An MCP Proxy that doesn't answer for a moment is still waiting. */
  async signIn(service: ConnectService): Promise<SignInState> {
    const row = await this.row(service).catch(() => undefined);
    if (row === undefined) return { state: "waiting" };
    if (!row) return { state: "failed", line: "It was removed from MCP Proxy." };
    if (row.status === "Connected") return { state: "connected" };
    if (row.signInFailure) return { state: "failed", line: `The sign-in didn't work: ${row.signInFailure}.` };
    return row.signInCancelled ? { state: "cancelled" } : { state: "waiting" };
  }

  /** Cancel on the row: the sign-in link stops working; the server stays, signed out. */
  async cancel(service: ConnectService): Promise<void> {
    const row = await this.row(service).catch(() => null);
    if (row && row.status === "Signing in") await this.ask("mcp-proxy.change", { action: "cancelLogin", scope: "", name: row.server.name, id: row.id }, z.unknown()).catch(() => undefined);
  }
}
