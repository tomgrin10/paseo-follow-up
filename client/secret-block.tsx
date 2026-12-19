import { useEffect, useRef, useState } from "react";
import { AppState, Platform, View } from "react-native";
import { Icon, copyText } from "@getpaseo/plugin/client/ui";
import { useRoutedRpc as useRpc } from "./fleet";
import { useText } from "./i18n";
import { Pressable, Text } from "./text";
import { Spinner } from "./motion";
import { text } from "./kit";
import { readable } from "./theme";
import { secretRevealRpc } from "../shared/contracts";
import type { SecretBlock } from "../shared/cards";
import type { BlockCtx } from "./card-blocks";

/**
 * A secret the agent gave the developer (docs/cards.md#a-secret, invariant 1020): the name, "hidden" under it, an eye and
 * Copy. Both read the value through `follow.secret-reveal` from the agent's host at that moment (routed there with the
 * fleet, invariant 903). The value lives only in this component's state while it shows: never a query cache, a draft or
 * storage. It hides again when the block scrolls out of view (web), when the app leaves the foreground, and on unmount.
 * After the store's lifetime the block reads "Expired".
 */
const mono = Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" });
const wrapAnywhere: object = Platform.OS === "web" ? { overflowWrap: "anywhere" } : {};
/** The name and the value: monospace, wrapping anywhere (a key has no spaces). */
const monoText = (compact: boolean | undefined, color: string, extra?: object) => [{ fontFamily: mono, fontSize: compact ? 13 : 12, lineHeight: 18, color, ...extra }, wrapAnywhere];
type Hover = { hovered?: boolean; pressed?: boolean };
/** How long Copy says "Copied" on itself (no toast: the button already says it). */
export const COPIED_MS = 1500;

export function SecretBlockView({ block, ctx }: { block: SecretBlock; ctx: BlockCtx }) {
  const c = ctx.theme.colors; const t = text(c, ctx.compact);
  const tr = useText();
  const reveal = useRpc(secretRevealRpc);
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState<"show" | "copy" | null>(null);
  const [expired, setExpired] = useState(!!block.expired);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), COPIED_MS); return () => clearTimeout(t); }, [copied]);
  const node = useRef<View>(null);
  useEffect(() => setExpired(!!block.expired), [block.expired]);
  // Out of sight, out of the screen: hidden again when the block leaves the viewport or the app the foreground.
  useEffect(() => {
    if (value === null) return;
    const away = (() => { try { return AppState.addEventListener("change", s => { if (s !== "active") setValue(null); }); } catch { return null; } })();
    const el = node.current as unknown as { nodeType?: number } | null;
    type Observer = { observe(el: unknown): void; disconnect(): void };
    const IO = (globalThis as { IntersectionObserver?: new (cb: (entries: { isIntersecting: boolean }[]) => void) => Observer }).IntersectionObserver;
    const watch = Platform.OS === "web" && IO && el && typeof el.nodeType === "number"
      ? new IO(entries => { if (entries.every(e => !e.isIntersecting)) setValue(null); }) : null;
    if (watch && el) watch.observe(el);
    return () => { away?.remove(); watch?.disconnect(); };
  }, [value !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const read = async (why: "show" | "copy") => {
    if (!ctx.cardId || busy) return;
    setBusy(why); setError(null);
    try {
      const out = await reveal({ workspaceId: ctx.workspaceId, card: ctx.cardId, block: block.id });
      if (out.state === "expired") { setExpired(true); setValue(null); return; }
      if (why === "show") setValue(out.value);
      else { await copyText(out.value); setCopied(true); }
    } catch (e) {
      setError(tr("cards.secret.failed", { name: block.name, why: e instanceof Error ? e.message : String(e) }));
    } finally { setBusy(null); }
  };

  const shown = value !== null;
  // Every icon says what it does on hover: the repo's hover title (IconButton's and Catch up's Tip), set on a wrapping
  // web View through its ref, since react-native-web drops `title` on a Pressable. The accessible names stay the buttons'.
  const eyeTip = tr(shown ? "cards.secret.hideTip" : "cards.secret.showTip"), copyTip = tr("cards.secret.copyTip");
  const eyeHost = useRef<View>(null), copyHost = useRef<View>(null);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    for (const [host, tip] of [[eyeHost, eyeTip], [copyHost, copyTip]] as const) (host.current as unknown as { setAttribute?: (k: string, v: string) => void } | null)?.setAttribute?.("title", tip);
  });
  const button = (icon: string, label: string, host: typeof eyeHost, onPress: () => void, word?: string, spinning?: boolean) => {
    const pressable = <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={!!busy} hitSlop={ctx.compact ? 0 : 4}
      style={(s: Hover) => ({ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, minWidth: ctx.compact ? 44 : 28, minHeight: ctx.compact ? 44 : 28, paddingHorizontal: word ? 9 : 0, borderRadius: 6, borderWidth: 1, borderColor: c.border, backgroundColor: s.pressed ? c.surface2 : s.hovered ? c.surface1 : "transparent", opacity: busy && !spinning ? 0.6 : 1 })}>
      {spinning ? <Spinner color={c.foregroundMuted} size={13} label={tr("cards.secret.reading", { name: block.name })} /> : <Icon name={icon as never} size={14} color={icon === "Check" ? readable(c.statusSuccess, c) : c.foreground} />}
      {!!word && <Text style={[t.meta, { color: c.foreground, fontWeight: "600" }]}>{word}</Text>}
    </Pressable>;
    return <View ref={host}>{pressable}</View>;
  };

  return <View ref={node} style={{ gap: 6 }}>
    {/* The name has the row to itself; "hidden" and the buttons share the line under it, so "Copied" never squeezes the
        name at panel or phone width. */}
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
      <View style={{ width: 28, height: 28, borderRadius: 7, backgroundColor: c.surface2, alignItems: "center", justifyContent: "center" }}>
        <Icon name="KeyRound" size={14} color={expired ? c.foregroundMuted : c.foreground} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={monoText(ctx.compact, expired ? c.foregroundMuted : c.foreground, { fontWeight: "600", lineHeight: 17 })}>{block.name}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: expired ? undefined : ctx.compact ? 44 : 28 }}>
          <Text style={[t.small, { flexShrink: 1 }, expired ? { color: readable(c.statusWarning, c), fontWeight: "600" } : null]}>{expired ? tr("cards.secret.expired") : shown ? "" : tr("cards.secret.hidden")}</Text>
          {!expired && <View style={{ flexDirection: "row", gap: 6, flexShrink: 0 }}>
            {button(shown ? "EyeOff" : "Eye", tr(shown ? "cards.secret.hide" : "cards.secret.reveal", { name: block.name }), eyeHost, () => shown ? setValue(null) : void read("show"), undefined, busy === "show")}
            <View accessibilityLiveRegion="polite">{button(copied ? "Check" : "Copy", copied ? tr("cards.secret.copied") : tr("cards.secret.copyLabel", { name: block.name }), copyHost, () => void read("copy"), tr(copied ? "cards.secret.copied" : "cards.secret.copy"), busy === "copy")}</View>
          </View>}
        </View>
      </View>
    </View>
    {shown && <View style={{ borderRadius: 6, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, paddingHorizontal: 10, paddingVertical: 8 }}>
      <Text selectable style={monoText(ctx.compact, c.foreground)}>{value}</Text>
    </View>}
    {expired && <Text style={t.meta}>{tr("cards.secret.expiredHint")}</Text>}
    {!!error && <Text accessibilityRole="alert" style={[t.meta, { color: readable(c.statusDanger, c) }]}>{error}</Text>}
  </View>;
}
