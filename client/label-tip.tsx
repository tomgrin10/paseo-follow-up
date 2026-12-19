import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Dimensions, Platform, View } from "react-native";
import { Text } from "./text";
import { labelPlace } from "../shared/hover-title";
import { emit, hosts, labelPalette, newHostId, shownFor, subscribe } from "./label-store";

/** The label state lives in label-store (no Text import), so hover-title can show a label without a cycle (invariant 357). */
export { labelNow, setLabelPalette, showLabel } from "./label-store";

type Measurable = { measureInWindow?(cb: (x: number, y: number, w: number, h: number) => void): void };

/** Draws the long-press label on native when it is the topmost host. Mounted in Layer and beside every ToastHost. */
export function LabelHost() {
  const [id] = useState(newHostId);
  useEffect(() => { hosts.push(id); emit(); return () => { hosts.splice(hosts.indexOf(id), 1); emit(); }; }, [id]);
  const shown = useSyncExternalStore(subscribe, () => shownFor(id), () => null);
  const frame = useRef<View>(null);
  const palette = labelPalette();
  const [spot, setSpot] = useState<{ key: number; left: number; top: number } | null>(null);
  if (Platform.OS === "web" || !shown) return null;
  const at = spot?.key === shown.at ? spot : null;
  const setAt = (p: { left: number; top: number }) => setSpot({ key: shown.at, ...p });
  // Laid out unseen first; its size and the host's place in the window put it against the control.
  const place = (w: number, h: number) => {
    const win = Dimensions.get("window");
    const control = shown.control;
    if (!control) { setAt({ left: (win.width - w) / 2, top: win.height - h - 32 }); return; }
    const spot = labelPlace(control, { width: w, height: h }, win);
    const origin = frame.current as unknown as Measurable | null;
    if (origin?.measureInWindow) origin.measureInWindow((x, y) => setAt({ left: spot.left - x, top: spot.top - y }));
    else setAt({ left: spot.left, top: spot.top });
  };
  return <View ref={frame} pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, zIndex: 1000 }}>
    <View accessibilityLiveRegion="polite" onLayout={e => { if (!at) place(e.nativeEvent.layout.width, e.nativeEvent.layout.height); }}
      style={{ position: "absolute", left: at?.left ?? 0, top: at?.top ?? 0, opacity: at ? 1 : 0, maxWidth: Math.min(320, Dimensions.get("window").width - 16),
        paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: palette.fill, borderWidth: 1, borderColor: palette.border,
        shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 20, shadowOffset: { width: 0, height: 6 }, elevation: 8 }}>
      <Text style={{ color: palette.text, fontSize: 13, fontWeight: "500", textAlign: "center" }}>{shown.text}</Text>
    </View>
  </View>;
}
