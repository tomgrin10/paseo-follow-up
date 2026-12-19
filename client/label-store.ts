import { Platform } from "react-native";
import { DEFAULT_LABEL_PALETTE, drawLabel, type LabelDoc, type LabelEl, type LabelPalette, type LabelRect } from "../shared/hover-title";
import { notice } from "./toast-store";

/**
 * Where an icon's long-press label shows (hoverTitle, invariant 1009). Never through the toast list: a label would take
 * an Undo's place at the limit, or be dropped behind three errors. Web: one element on the body, above every layer
 * (drawLabel). Native: the most recently mounted LabelHost draws it, and every Layer mounts one inside its Modal, so a
 * label in a dialog or the image viewer shows above it; with no host at all the host toast says it (notice). Either way
 * it stands against the control it names (`labelPlace`: under it, or above it with no room), never at the screen's foot.
 */
const SHOW_MS = 2500;
export const hosts: number[] = [];
let nextHost = 1;
/** A new host id (LabelHost). */
export const newHostId = () => nextHost++;
let current: { text: string; at: number; control: LabelRect | null } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
export const emit = () => { for (const l of listeners) l(); };
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

let palette: LabelPalette = DEFAULT_LABEL_PALETTE;
/** The leading ToastHost hands over its theme's colours (labelPalette), so the label is the theme's inverse. */
export function setLabelPalette(next: LabelPalette): void { palette = next; }

/** `control`: the pressed control's box in window coordinates, so the label stands against it. */
export function showLabel(text: string, control: LabelRect | null = null): void {
  const doc = Platform.OS === "web" ? (globalThis as { document?: LabelDoc }).document : undefined;
  if (timer) clearTimeout(timer);
  if (doc) {
    const el: LabelEl | null = drawLabel(doc, text, palette, control);
    if (el) { timer = setTimeout(() => { el.style.opacity = "0"; }, SHOW_MS); return; }
  }
  if (!hosts.length) { notice(text); return; }
  current = { text, at: Date.now(), control };
  emit();
  timer = setTimeout(() => { current = null; emit(); }, SHOW_MS);
}

/** The label now and the host that draws it (tests). */
export const labelNow = () => ({ text: current?.text ?? null, control: current?.control ?? null, host: hosts.at(-1) ?? null });

/** The label the host draws, if it is the topmost host. */
export const shownFor = (id: number) => hosts.at(-1) === id ? current : null;
/** The current palette (LabelHost). */
export const labelPalette = () => palette;
