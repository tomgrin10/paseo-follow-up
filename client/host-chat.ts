import * as ui from "@getpaseo/plugin/client/ui";
import { createContext, useContext, type ComponentType } from "react";

/**
 * Paseo's chat components a plugin may embed, read off `@getpaseo/plugin/client/ui` at call time (each is undefined in
 * an app older than it; the SDK this plugin builds against may predate them, so they are typed here).
 * - `<AgentChat>` (Paseo 0.20+): an agent's whole conversation as its tab shows it, other plugins' cards included.
 *   Follow-up mounts it only without its composer (the composer edits a draft of its own, `a-reply-draft-is-kept`).
 */
export type AgentChatProps = { agentId: string; hostId?: string; composer?: false | { controls?: "all" | "none"; placeholder?: string }; testID?: string };
const component = <P>(name: string): ComponentType<P> | null => {
  const c = (ui as unknown as Record<string, unknown>)[name];
  return typeof c === "function" || (typeof c === "object" && c !== null) ? c as ComponentType<P> : null;
};
export const hostAgentChat = () => component<AgentChatProps>("AgentChat");

/**
 * True inside the Chat section's embedded `<AgentChat>` (#683). Follow-up's turn-end card ("Finished · …") says what
 * the workspace view already shows and sits under the reply, so at the section's height it would fill the view as it
 * opens; its renderer draws nothing here, as Follow-up's own body leaves it out.
 */
export const InChatSection = createContext(false);
export const useInChatSection = () => useContext(InChatSection);

type ScrollableNode = { style?: Record<string, string>; scrollTop: number; scrollLeft: number;
  addEventListener(k: "scroll", f: () => void): void; removeEventListener(k: "scroll", f: () => void): void };
/**
 * Keeps the Chat section's crop box (Paseo's agent line and empty tail cropped inside it, #1008) where it is. Web only:
 * `overflow: hidden` can still be scrolled by code, so a `scrollIntoView` inside Paseo's chat (find in chat, jump to a
 * message) would scroll the crop box and show the cropped tail. `clip` can't be scrolled; a browser without it is put
 * back on scroll. On native the ref isn't a DOM node and nothing happens. Returns the cleanup.
 */
export function holdCrop(node: unknown): () => void {
  const n = node as ScrollableNode | null;
  if (!n || typeof n.addEventListener !== "function" || !n.style) return () => {};
  n.style.overflow = "clip";
  const back = () => { if (n.scrollTop) n.scrollTop = 0; if (n.scrollLeft) n.scrollLeft = 0; };
  n.addEventListener("scroll", back);
  return () => n.removeEventListener("scroll", back);
}
