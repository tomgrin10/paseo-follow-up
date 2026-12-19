// A scrolling pane with a bar docked under it (`a-focused-field-and-its-send-stay-in-view`). Home's detail pane, the
// Overseer's pane and setup draw through it, so none of them handles the keyboard or a focused field its own way.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Platform, View, type StyleProp, type ViewStyle } from "react-native";
import { dockMaxHeight, dockState, isField, revealFocused, type DockNode, type DockState } from "./dock";
import { KeyboardRoom, ScrollView, useKeyboard } from "./keyboard";
import { DockListOut, DockOverlay, dockOverlayStore, type DockOverlayStore } from "./float-over";

type Doc = { activeElement?: DockNode | null };
type DomNode = DockNode & { contains(n: unknown): boolean; addEventListener(e: string, f: (e: { target: unknown }) => void): void; removeEventListener(e: string, f: (e: { target: unknown }) => void): void };

/**
 * The pane: `header`, a scroll view holding `children`, and the bar `dock(yields)` draws under it. On a phone, while
 * a field in the pane has focus or the keyboard is up, `yields` is true and the dock drops its extras (Home's Sign
 * off row, setup's Back and Continue), the pane stops above the keyboard (it is a KeyboardRoom, client/keyboard.tsx),
 * and the focused field's primary form (the field with its Send, marked PRIMARY_FORM; on native, the field with room
 * for its Send) scrolls into view, again whenever the keyboard or the dock changes size.
 *
 * a-docked-half-scrolls-on-its-own: the dock is at most a share of the pane (`dockMaxHeight`) and scrolls on its own
 * when what it holds is taller, so a long question docked under its card still reaches its last option and Send. A
 * dock never caps its own height (a cap with no scroller cuts off what is past it).
 */
export function DockedPane({ compact, header, children, dock, dockFrameStyle, style, contentContainerStyle, scrollRef }: {
  compact: boolean; header?: ReactNode | ((s: DockState) => ReactNode); children: ReactNode; dock?: (s: DockState) => ReactNode;
  /** The dock's frame, outside its scroller: a top hairline here stays put while the dock scrolls. */
  dockFrameStyle?: StyleProp<ViewStyle>;
  style?: StyleProp<ViewStyle>; contentContainerStyle?: StyleProp<ViewStyle>;
  scrollRef?: React.MutableRefObject<unknown>;
}) {
  const root = useRef<View | null>(null);
  const dockRef = useRef<View | null>(null);
  const ownScroll = useRef<unknown>(null);
  const scroll = scrollRef ?? ownScroll;
  const [focus, setFocus] = useState({ field: false, inDock: false });
  const [paneHeight, setPaneHeight] = useState(0);
  // A `/` list open in the dock draws past the dock's scroller (DockListOut): while it's open the scroller doesn't clip.
  const [listOut, setListOut] = useState(false);
  // Native: what floats out of the dock is drawn in the pane's overlay layer instead (DockOverlay).
  const overlay = useMemo(dockOverlayStore, []);
  const keyboard = useKeyboard(compact);
  const state = dockState({ compact, fieldFocused: focus.field, fieldInDock: focus.inDock, keyboardUp: keyboard.up });
  const yields = state.yields;
  const inDock = (n: unknown) => !!n && !!(dockRef.current as unknown as DomNode | null)?.contains(n);
  // Web: track focus inside the pane, and keep the focused field's form on screen.
  const reveal = () => {
    if (Platform.OS !== "web") return;
    const node = root.current as unknown as DomNode | null;
    const active = (globalThis as { document?: Doc }).document?.activeElement;
    if (node && active && node.contains(active)) revealFocused(active);
  };
  useEffect(() => {
    if (Platform.OS !== "web" || !compact) return;
    const node = root.current as unknown as DomNode | null;
    if (!node) return;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number, f: () => void) => { const t = setTimeout(() => { timers.delete(t); f(); }, ms); timers.add(t); };
    const onIn = (e: { target: unknown }) => {
      if (!isField(e.target as DockNode)) return;
      setFocus({ field: true, inDock: inDock(e.target) });
      // Once the dock has yielded and the keyboard has settled.
      later(0, reveal); later(320, reveal);
    };
    const onOut = () => later(0, () => {
      const active = (globalThis as { document?: Doc }).document?.activeElement;
      const field = !!active && node.contains(active) && isField(active);
      setFocus({ field, inDock: field && inDock(active) });
    });
    node.addEventListener("focusin", onIn); node.addEventListener("focusout", onOut);
    return () => { node.removeEventListener("focusin", onIn); node.removeEventListener("focusout", onOut); timers.forEach(clearTimeout); };
  }, [compact]);
  useEffect(() => { if (yields) { reveal(); const t = setTimeout(reveal, 320); return () => clearTimeout(t); } }, [yields, state.typingInContent, keyboard.top]);
  const docked = dock?.(state);
  const maxHeight = dockMaxHeight(paneHeight, focus.inDock);
  return <KeyboardRoom compact={compact} style={style}><View ref={root} testID="follow-up-docked-pane" style={{ flex: 1 }}
    onLayout={e => { const h = Math.round(e.nativeEvent.layout.height); setPaneHeight(p => (Math.abs(p - h) > 1 ? h : p)); }}>
    {typeof header === "function" ? header(state) : header}
    <ScrollView ref={scroll as never} style={{ flex: 1 }} contentContainerStyle={contentContainerStyle} keyboardShouldPersistTaps="handled" revealRoom={NATIVE_SEND_ROOM}>{children}</ScrollView>
    <View ref={dockRef} style={[docked ? dockFrameStyle : null, maxHeight ? { maxHeight, flexShrink: 0 } : null]}>
      {docked ? <DockListOut.Provider value={setListOut}><DockOverlay.Provider value={overlay}><ScrollView {...({ dataSet: { dockScroll: "1" } } as object)} style={[{ flexGrow: 0, flexShrink: 1, minHeight: 0 }, listOut ? LET_OUT : null]} keyboardShouldPersistTaps="handled" bounces={false}>{docked}</ScrollView></DockOverlay.Provider></DockListOut.Provider> : null}
    </View>
    {Platform.OS !== "web" && <OverlayLayer store={overlay} pane={root} />}
  </View></KeyboardRoom>;
}

/**
 * The pane's overlay layer (native): the dock's floating item, placed in pane coordinates from the window point it was
 * measured at, outside the dock's scroller so nothing clips it. Empty, it draws nothing.
 */
function OverlayLayer({ store, pane }: { store: DockOverlayStore; pane: React.RefObject<View | null> }) {
  const item = useSyncExternalStore(store.subscribe, store.get, store.get);
  const [at, setAt] = useState<{ x: number; y: number; height: number } | null>(null);
  const open = !!item;
  useEffect(() => {
    if (!open) return;
    (pane.current as unknown as { measureInWindow?(f: (x: number, y: number, w: number, h: number) => void): void } | null)?.measureInWindow?.((x, y, _w, height) => setAt(old => old && old.x === x && old.y === y && old.height === height ? old : { x, y, height }));
  }, [open, pane, item?.y]);
  if (!item || !at) return null;
  return <View testID="dock-overlay" pointerEvents="box-none" style={{ position: "absolute", left: item.x - at.x, width: item.width, bottom: at.height - (item.y - at.y), zIndex: 50 }}>{item.node}</View>;
}

/** The dock's scroller while a list in it is open: nothing clipped (web's longhands override the scroller's own). */
const LET_OUT = { overflow: "visible", overflowX: "visible", overflowY: "visible" } as unknown as ViewStyle;

/** Native: what is kept clear under the focused input, about one row of actions (Send) plus the gap above it. */
const NATIVE_SEND_ROOM = 96;
