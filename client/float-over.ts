// The reply box's `/` list opening below the box (the-slash-list-floats) asks the agent card holding it to let it out:
// the card normally clips what draws past it, so while the list is open below, it draws past its edge and above the
// cards after it, as it does for its ? hint. Kept in its own module so the card and the reply box share it without a
// cycle.
import { createContext, type ReactNode } from "react";

/** Set by the agent card; the list calls it with true while it's open below the box, false when it closes or moves. */
export const LetListOut = createContext<((out: boolean) => void) | null>(null);

/**
 * Set by the panel's column slot holding a card: each slot is its own stacking context, so a card drawing past its
 * edge (an open `/` list below the box, its ? hint) asks its slot to rise over the slots after it while it's out.
 */
export const RaiseSlot = createContext<((up: boolean) => void) | null>(null);

/**
 * Set by a docked pane's dock (client/docked-pane.tsx): the dock scrolls on its own (invariant 307), so it clips what
 * draws past its edges. The list calls it with true while it's open, and the dock's scroller lets it out until it
 * closes, so a list above a docked box rises over the pane above the dock (Home's phone dock with the keyboard up).
 */
export const DockListOut = createContext<((open: boolean) => void) | null>(null);

/** What floats out of a dock on native: the node, and the window point its bottom edge sits on, with its width. */
export type DockOverlayItem = { node: ReactNode; x: number; y: number; width: number } | null;
export type DockOverlayStore = { get(): DockOverlayItem; set(item: DockOverlayItem): void; subscribe(f: () => void): () => void };
/**
 * Native only (DockedPane): a phone's ScrollView clips its children whatever `overflow` says, so a `/` list open in the
 * dock is drawn in the pane's own overlay layer, outside the dock's scroller, its bottom at the box's top. A store, not
 * state: the list sets it on each render and only the overlay redraws (no render loop through the dock). Not a Modal:
 * a modal would take focus from the field and drop the keyboard.
 */
export const DockOverlay = createContext<DockOverlayStore | null>(null);
export function dockOverlayStore(): DockOverlayStore {
  let item: DockOverlayItem = null;
  const listeners = new Set<() => void>();
  return { get: () => item, set: next => { item = next; for (const f of listeners) f(); }, subscribe: f => { listeners.add(f); return () => { listeners.delete(f); }; } };
}
