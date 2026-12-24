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
export type Taken = Pick<ReplyTo, "agentId" | "workspaceId" | "title">;
export type ItemReplyDeps = {
  world: (target: ReplyTarget) => Promise<ReplyWorld>;
  /** Asks Paseo about one agent the kept list doesn't have: whether it can take a message. Throws when Paseo can't say. */
  look: (agentId: string) => Promise<boolean>;
  /** The reply already queued under this id: who got it and what it was about; null when none is known. Resolves once it is saved. */
  taken: (replyId: string) => Promise<Taken | null>;
  /** Queues the message once per `replyId` (the message queue's enqueueOnce); false when an earlier try had queued it. */
  send: (to: Taken, text: string, replyId: string, by: string, images: ImageRef[]) => Promise<boolean>;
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
/** Who would read a reply about `target` now, for what can go with it (images); null when nobody would. */
export async function replyReader(d: Pick<ItemReplyDeps, "world" | "look">, target: ReplyTarget): Promise<string | null> {
  const to = await recipient(d, target);
  return "refusal" in to ? null : to.agentId;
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
  // A retry whose first try was queued: the item may have changed or left since, and the words were about what it was then.
  const taken = await d.taken(input.replyId);
  if (taken) return { agentId: taken.agentId, at: await mark(d, input.target, taken, actor) };
  const to = await planReply(d, input.target, input.words, actor);
  const byline = onBehalfLine(actor);
  const queued = await d.send(to, `${replyMessage(input.target, to, input.words)}${byline ? `\n${byline}` : ""}`, input.replyId, ledgerBy(actor), input.images ?? []);
  // Queued by a try nobody remembers the item of: what is here now may not be it, so nothing is marked.
  return { agentId: to.agentId, at: queued ? await mark(d, input.target, to, actor) : new Date((d.now ?? Date.now)()).toISOString() };
}
async function mark(d: ItemReplyDeps, target: ReplyTarget, to: Taken, actor: Actor): Promise<string> {
  const at = new Date((d.now ?? Date.now)()).toISOString();
  // "You replied" is the developer's: another agent's reply doesn't mark the row.
  if (actor.kind !== "agent") {
    if ("alert" in target) await d.markHome(target.alert, to.title, at);
    else if ("issue" in target) await d.markHome(replyKey(target), to.title, at);
    // The Assistant's own cards and a permission have no workspace row to mark.
    else if (to.workspaceId) await d.mutate(to.workspaceId, w => { w.replies = withReply(w.replies, replyKey(target), to.title, at); }).catch(() => undefined);
  }
  return at;
}
