import { forwardNote, isAgentNote, messageSender } from "./message-sender";
import { isImageLine } from "./images";
import { isCompactCommand } from "./status";

/** What a turn's timeline rows say about its prompt (a-stopped-prompt-is-not-a-failed-turn, a-send-never-replaces-a-turn). */
export type TurnEntry = { item: unknown; turnId?: string | null };
type Item = { type?: string; text?: unknown; messageId?: unknown; clientMessageId?: unknown; images?: unknown; pluginId?: unknown; agentMessage?: { event?: unknown; text?: unknown; sender?: { id?: unknown } } };
const isPrompt = (item: unknown) => (item as Item | null)?.type === "user_message" || isAgentNote(item);
/** A row a plugin added (Follow-up's own card) says nothing about what the agent did. */
const isPluginRow = (item: unknown) => { const i = item as Item | null; return !!i && (i.type === "plugin" || typeof i.pluginId === "string"); };

/** A message as it can be sent again: its words, who it is from, and how many images are lost with it. */
export type StoppedMessage = { text: string; messageIds: string[]; /** The agent that sent it; absent: the developer's own words. */ from?: string; images: number };

const idsOf = (item: unknown): string[] => [(item as Item).messageId, (item as Item).clientMessageId].filter((id): id is string => typeof id === "string" && !!id);
/** The message a prompt row holds, or null when it isn't one a person or an agent sent (a schedule, a hook, a /compact, Follow-up's own batch). */
function messageOf(raw: unknown): StoppedMessage | null {
  const item = (forwardNote(raw) ?? raw) as Item;
  const messageIds = idsOf(item);
  const images = Array.isArray(item.images) ? item.images.length : 0;
  if (isAgentNote(item)) {
    const from = item.agentMessage?.sender?.id, text = item.agentMessage?.text;
    if ((item.agentMessage?.event ?? "message") !== "message" || typeof text !== "string" || !text.trim()) return null;
    return { text, messageIds, images, ...(typeof from === "string" && from ? { from } : {}) };
  }
  if (typeof item.text !== "string" || !item.text.trim() || isCompactCommand(item.text)) return null;
  const s = messageSender(item.text);
  if (s.kind === "developer") return s.text.trim() ? { text: s.text, messageIds, images } : null;
  if (s.kind === "agent") return s.event === "message" && s.text.trim() ? { text: s.text, messageIds, images, ...(s.agentId ? { from: s.agentId } : {}) } : null;
  if (s.kind === "overseer-forward" || s.kind === "follow-up" && s.what === "answer") return { text: item.text, messageIds, images };
  return null;
}

/** Which images a prompt row holds. Paseo names an attachment's file by its bytes, so the same picture has the same path. */
const picturesOf = (raw: unknown): string => {
  const { images } = (forwardNote(raw) ?? raw) as Item;
  return Array.isArray(images) ? images.map(i => String((i as { path?: unknown; id?: unknown } | null)?.path ?? (i as { id?: unknown } | null)?.id)).sort().join("\n") : "";
};
/** The same message again: its words and its images. Our line for a lone image with no image on the row proves nothing. */
const sameMessage = (a: unknown, b: unknown): boolean => {
  const text = messageOf(a)?.text.trim(), pictures = picturesOf(a);
  return !!text && messageOf(b)?.text.trim() === text && picturesOf(b) === pictures && (!!pictures || !isImageLine(text));
};

/**
 * What the timeline says about the stopped turn: `ran` when anything but a prompt is recorded under it, `message` when
 * its prompt is there with nothing after it, `other` when that prompt isn't one to send again, `resent` when the same
 * words and images came again later, else `unseen`.
 */
export function stoppedTurn(entries: readonly TurnEntry[], turnId: string): { state: "ran" | "resent" | "unseen" } | { state: "other"; messageIds: string[] } | { state: "message"; messageIds: string[]; message: StoppedMessage } {
  const own = entries.filter(e => e.turnId === turnId && !isPluginRow(e.item));
  if (own.some(e => !isPrompt(e.item))) return { state: "ran" };
  const first = own[0];
  if (!first) return { state: "unseen" };
  const message = messageOf(first.item);
  if (!message) return { state: "other", messageIds: idsOf(first.item) };
  const later = entries.slice(entries.indexOf(first) + 1).filter(e => isPrompt(e.item));
  if (later.some(e => sameMessage(first.item, e.item))) return { state: "resent" };
  return { state: "message", messageIds: message.messageIds, message };
}

/** Whether a message id is on any prompt row. */
export const hasMessage = (entries: readonly TurnEntry[], messageId: string): boolean => entries.some(e => isPrompt(e.item) && JSON.stringify([(e.item as Item).messageId, (e.item as Item).clientMessageId, (e.item as { callId?: unknown }).callId]).includes(messageId));

/** The live turn can take a message now: something is recorded under it. Entries without turn ids (an older host) can't tell, and read as yes; no entries at all is a first turn that shows nothing yet. */
export function turnTakesMessages(entries: readonly TurnEntry[], turnId: string | null): boolean {
  if (!entries.length) return false;
  if (!turnId || !entries.some(e => e.turnId)) return true;
  return entries.some(e => e.turnId === turnId && !isPluginRow(e.item));
}
