// A hidden sidebar view does no work (`a-hidden-sidebar-does-no-work`, invariant 949). Paseo keeps the sidebar view
// mounted while the phone's drawer or a collapsed sidebar is closed, so a live list would redraw every update nobody
// can see. While the view is off screen its content is held: React's `Activity` in "hidden" mode keeps the tree and
// its state but releases its store subscriptions, so updates draw nothing; when the view shows again, the
// subscriptions come back and the list catches up in one render.
//
// Off screen means either of:
// - the host says so: `visible === false` on the view's props (a host that passes it);
// - on web, the view's box doesn't intersect the window: Paseo hides the closed drawer with `display: none`, which an
//   IntersectionObserver reports.
// A host that says neither (native app before a `visible` prop) and a React without `Activity` draw as before.
import * as React from "react";
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Platform, View } from "react-native";

type ActivityType = ComponentType<{ mode: "visible" | "hidden"; children?: ReactNode }>;

/** React's `Activity` (19.2+), or null on an older React, where nothing is held. */
export const hostActivity = (react: unknown = React): ActivityType | null => {
  const a = (react as { Activity?: unknown } | null)?.Activity;
  return a && (typeof a === "function" || typeof a === "object" || typeof a === "symbol") ? a as ActivityType : null;
};

/** Hidden when the host says so, or when the window can't see the view; unknown is shown. */
export function offScreen(visible: unknown, intersecting: boolean | null): boolean {
  return visible === false || intersecting === false;
}

type Observer = { observe(el: unknown): void; disconnect(): void };
type ObserverCtor = new (cb: (entries: { isIntersecting: boolean }[]) => void) => Observer;

/** Web: whether the element is in the window (null until the first report, or where the browser has no observer). */
export function useIntersecting(ref: React.RefObject<unknown>, ctor: ObserverCtor | undefined = (globalThis as { IntersectionObserver?: ObserverCtor }).IntersectionObserver, platform: string = Platform.OS): boolean | null {
  const [seen, setSeen] = useState<boolean | null>(null);
  useEffect(() => {
    if (platform !== "web" || !ctor || !ref.current) return;
    let io: Observer | null = null;
    try {
      io = new ctor(entries => { const last = entries[entries.length - 1]; if (last) setSeen(last.isIntersecting); });
      io.observe(ref.current);
    } catch { return; }
    return () => { try { io?.disconnect(); } catch { /* gone */ } };
  }, [ref, ctor, platform]);
  return seen;
}

/** Holds `children` while the view is off screen; draws them as they are where it can't tell or can't hold. */
export function HoldWhileHidden({ visible, children, activity = hostActivity(), observer, platform }: { visible?: unknown; children: ReactNode; activity?: ActivityType | null; observer?: ObserverCtor; platform?: string }) {
  const box = useRef<View>(null);
  const intersecting = useIntersecting(box, observer, platform);
  const hidden = offScreen(visible, intersecting);
  const Activity = activity;
  return <View ref={box} testID="follow-up-hold" style={{ flex: 1, minHeight: 0 }}>
    {Activity ? <Activity mode={hidden ? "hidden" : "visible"}>{children}</Activity> : children}
  </View>;
}
