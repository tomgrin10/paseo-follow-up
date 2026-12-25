import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Platform, ScrollView, View, type GestureResponderEvent } from "react-native";
import { Pressable } from "./text";
import { FILL } from "./full-window";
import { STABLE_GUTTER } from "./scroll-gutter";
import { MAX_ZOOM, moveZoom, NO_ZOOM, type Point, type Zoom } from "../shared/image-zoom";

/** Whether an opened image zooms in the viewer itself: the phone apps. A browser zooms its own page. */
export const zoomsHere = () => Platform.OS !== "web";
/** A finger that moved less than this is a tap. */
const TAP_SLOP = 8;
/** How long one still finger rests before it holds, so a pinch's first finger never does. */
const HOLD_MS = 150;

/**
 * The layer an opened image zooms in (`an-opened-image-zooms`, invariant 1405.2): two fingers zoom, one moves it, in
 * every viewer. It fills the window, so a zoomed image can be caught anywhere; draw it after the dim and before the X
 * and the moves, which then stay on top. `top` and `bottom` are what those take: the image opens in the middle of the
 * rest. iOS has the platform's own zoom (ScrollView's `maximumZoomScale`, which Android's ScrollView ignores); Android
 * gets the same from the touches themselves, since a plugin can't import the host's gesture library.
 *
 * A tap says whether it was on the image; `onHold` is one finger resting on it (a pair's other side).
 */
export function Zoomable({ top, bottom, onTap, onHold, label, children }: { top: number; bottom: number; onTap: (onImage: boolean) => void; onHold?: (held: boolean) => void; label?: string; children: ReactNode }) {
  const named = label ? { accessible: true, accessibilityRole: "button" as const, accessibilityLabel: label } : { accessible: false };
  if (Platform.OS === "ios") return <ScrollView style={[STABLE_GUTTER, FILL]} contentContainerStyle={{ flexGrow: 1 }} maximumZoomScale={MAX_ZOOM} minimumZoomScale={1} centerContent showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
    <Pressable accessible={false} onPress={() => onTap(false)} style={{ flexGrow: 1, alignItems: "center", justifyContent: "center", paddingTop: top, paddingBottom: bottom }}>
      <Pressable {...named} unstable_pressDelay={HOLD_MS} onPress={() => onTap(true)} onPressIn={onHold && (() => onHold(true))} onPressOut={onHold && (() => onHold(false))}>{children}</Pressable>
    </Pressable>
  </ScrollView>;
  return <TouchZoom top={top} bottom={bottom} onTap={onTap} onHold={onHold} named={named}>{children}</TouchZoom>;
}

function TouchZoom({ top, bottom, onTap, onHold, named, children }: { top: number; bottom: number; onTap: (onImage: boolean) => void; onHold?: (held: boolean) => void; named: object; children: ReactNode }) {
  const x = useRef(new Animated.Value(0)).current; const y = useRef(new Animated.Value(0)).current; const scale = useRef(new Animated.Value(1)).current;
  const view = useRef<Zoom>(NO_ZOOM);
  const layer = useRef({ width: 0, height: 0 }); const size = useRef({ width: 0, height: 0 });
  /** The fingers and the zoom the current move started from; starts over whenever a finger joins or lifts. */
  const start = useRef<{ view: Zoom; touches: Point[] } | null>(null);
  const first = useRef<Point | null>(null); const tap = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null); const holding = useRef(false);
  const place = () => {
    const room = { width: layer.current.width, height: Math.max(1, layer.current.height - top - bottom) };
    return { center: { x: room.width / 2, y: top + room.height / 2 }, size: size.current, room };
  };
  const show = (v: Zoom) => { view.current = v; x.setValue(v.x); y.setValue(v.y); scale.setValue(v.scale); };
  const letGo = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (holding.current) { holding.current = false; onHold?.(false); }
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const fingers = (e: GestureResponderEvent): Point[] => {
    const t = e.nativeEvent.touches ?? [];
    return (t.length ? t.slice(0, 2) : [e.nativeEvent]).map(p => ({ x: p.pageX, y: p.pageY }));
  };
  const onImage = (p: Point) => {
    const { center } = place(); const v = view.current;
    return Math.abs(p.x - center.x - v.x) <= size.current.width * v.scale / 2 && Math.abs(p.y - center.y - v.y) <= size.current.height * v.scale / 2;
  };
  const end = () => { letGo(); start.current = null; };
  return <View {...named} style={{ ...FILL, alignItems: "center", justifyContent: "center", paddingTop: top, paddingBottom: bottom }}
    onLayout={e => { const { width, height } = e.nativeEvent.layout; layer.current = { width, height }; }}
    onStartShouldSetResponder={() => true} onMoveShouldSetResponder={() => true} onResponderTerminationRequest={() => false}
    onResponderGrant={e => {
      const at = fingers(e);
      start.current = { view: view.current, touches: at }; first.current = at[0]!; tap.current = at.length === 1;
      if (onHold && at.length === 1) timer.current = setTimeout(() => { timer.current = null; holding.current = true; onHold(true); }, HOLD_MS);
    }}
    onResponderMove={e => {
      const at = fingers(e); const from = start.current;
      if (!from) return;
      if (tap.current && (at.length > 1 || Math.hypot(at[0]!.x - first.current!.x, at[0]!.y - first.current!.y) > TAP_SLOP)) { tap.current = false; letGo(); }
      if (at.length !== from.touches.length) { start.current = { view: view.current, touches: at }; return; }
      if (!tap.current) show(moveZoom(from, at, place()));
    }}
    onResponderRelease={() => {
      const tapped = tap.current && !holding.current; const at = first.current;
      end();
      if (tapped && at) onTap(onImage(at));
    }}
    onResponderTerminate={end}>
    <Animated.View pointerEvents="none" onLayout={e => { const { width, height } = e.nativeEvent.layout; size.current = { width, height }; }}
      style={{ transform: [{ translateX: x }, { translateY: y }, { scale }] }}>{children}</Animated.View>
  </View>;
}
