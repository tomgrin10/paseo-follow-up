import { keyIn } from "../shared/secret-shape";
import { KEY_IN_REPLY, replyKey, replyMessage, replyRecipient, withReply, type ReplyTarget, type ReplyTo, type ReplyWorld } from "../shared/item-reply";
import { ledgerBy, onBehalfLine, type Actor } from "../shared/actor";
import type { ImageRef } from "../shared/images";
import type { Workspace } from "../shared/model";

/**
 * Sends a Reply about one item or card (follow.reply-item, shared/item-reply.ts says who gets it). Checked first (the item
 * is still there, somebody can read it, no key in the words of a secret's row), then queued once per `replyId`, then
 * marked "You replied" on the item. The item itself never changes: its own action still settles it.
 */
export type ItemReplyDeps = {
  world: (target: ReplyTarget) => Promise<ReplyWorld>;
  /** Asks Paseo about one agent the kept list doesn't have: whether it can take a message. Throws when Paseo can't say. */
  look: (agentId: string) => Promise<boolean>;
  /** Queues the message once per `replyId` (the message queue's enqueueOnce). */
  send: (agentId: string, text: string, replyId: string, by: string, images: ImageRef[]) => Promise<void>;
  mutate: (workspaceId: string, work: (w: Workspace) => void) => Promise<unknown>;
  /** Marks a Home row (server/alerts.ts). */
  markHome: (alert: string, title: string, at: string) => Promise<void>;
  now?: () => number;
};
/**
 * Who gets it, with every agent the item names looked up when the kept list lacks it: that list is empty until its first
 * read and leaves some agents out, and the words must never go to someone else because of it. Paseo can't say: the agent
 * counts as there (unknown-is-not-off), and the queue holds the message until it can be delivered.
 */
async function recipient(d: Pick<ItemReplyDeps, "world" | "look">, target: ReplyTarget): Promise<ReplyTo | { refusal: string }> {
  const world = await d.world(target);
  const looked = new Map<string, boolean>();
  for (;;) {
    const missing = new Set<string>();
    const to = replyRecipient(target, { ...world, alive: id => world.alive(id) || (looked.get(id) ?? (missing.add(id), false)) });
    if (!missing.size) return to;
    for (const id of missing) looked.set(id, await d.look(id).catch(() => true));
  }
}
export async function planReply(d: Pick<ItemReplyDeps, "world" | "look">, target: ReplyTarget, words: string, actor: Actor): Promise<ReplyTo> {
  if (actor.kind === "agent" && "permission" in target) throw new Error("Answer a permission with Paseo's respond_to_permission.");
  const to = await recipient(d, target);
  if ("refusal" in to) throw new Error(to.refusal);
  if (actor.kind === "agent" && actor.agentId === to.agentId) throw new Error("That reply would go to you: this item is your own.");
  if (to.secret && keyIn(words, to.secret.name)) throw new Error(KEY_IN_REPLY);
  return to;
}
export async function sendReply(d: ItemReplyDeps, input: { target: ReplyTarget; words: string; replyId: string; images?: ImageRef[] }, actor: Actor): Promise<{ agentId: string; at: string }> {
  const to = await planReply(d, input.target, input.words, actor);
  const byline = onBehalfLine(actor);
  await d.send(to.agentId, `${replyMessage(input.target, to, input.words)}${byline ? `\n${byline}` : ""}`, input.replyId, ledgerBy(actor), input.images ?? []);
  const at = new Date((d.now ?? Date.now)()).toISOString();
  // "You replied" is the developer's: another agent's reply doesn't mark the row.
  if (actor.kind !== "agent") {
    if ("alert" in input.target) await d.markHome(input.target.alert, to.title, at);
    else if ("issue" in input.target) await d.markHome(replyKey(input.target), to.title, at);
    // The Assistant's own cards and a permission have no workspace row to mark.
    else if (to.workspaceId) await d.mutate(to.workspaceId, w => { w.replies = withReply(w.replies, replyKey(input.target), to.title, at); }).catch(() => undefined);
  }
  return { agentId: to.agentId, at };
}
