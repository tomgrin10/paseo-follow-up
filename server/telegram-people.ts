import { clipText } from "../shared/clip-text";
import type { PairedUser } from "./telegram";

/**
 * a-line-answers-the-person-who-asked (docs/channels.md#who-asked): several people can be paired on Telegram, and what one
 * of them asked for never goes to another. Whose message it was is kept with the request; when that isn't known, only a
 * bot with one person has no doubt about it. Nobody here is picked because they wrote last.
 */

/**
 * The chat something for `chat` goes to, looked up when it goes out: theirs while they are paired, else null. Undefined:
 * nothing was kept about who asked, so the only person's. Null: it was kept that nobody knows (several were there), or
 * this already said so. It stays null, also once one person is left: never the one who happens to remain.
 */
export function askersChat(chat: string | number | null | undefined, paired: readonly PairedUser[]): number | null {
  if (chat === undefined) return paired.length === 1 ? paired[0]!.chatId : null;
  return chat === null ? null : paired.find(u => String(u.chatId) === String(chat))?.chatId ?? null;
}
/** What a route keeps until then: the asker's chat as it was kept with their request, paired still or not. */
export const keptChat = (chat: string | null | undefined, paired: readonly PairedUser[]): number | null => chat ? Number(chat) : askersChat(undefined, paired);

/** What `to` calls one of them: the name, or the user id when two have the same name. */
const called = (u: PairedUser, paired: readonly PairedUser[]) => paired.filter(x => x.name === u.name).length === 1 ? u.name : String(u.userId);
const people = (paired: readonly PairedUser[]) => paired.map(u => { const to = called(u, paired); return to === u.name ? to : `${to} (${u.name})`; }).join(", ");

/** Who telegram_send writes to: the one `to` names, else the only one. Throws rather than choose between several. */
export function personFor(to: string | undefined, paired: readonly PairedUser[]): PairedUser {
  if (!paired.length) throw new Error("Nobody is paired on Telegram yet. telegram_act { action: \"pair\" } makes a code.");
  if (!to) {
    if (paired.length === 1) return paired[0]!;
    throw new Error(`Nothing was sent: several people are paired, so say who it's for. Pass to: ${people(paired)}.`);
  }
  const by = paired.filter(u => String(u.userId) === to), named = by.length ? by : paired.filter(u => u.name === to);
  if (!named.length) throw new Error(`No paired person is called ${to}. Paired: ${people(paired)}.`);
  if (named.length > 1) throw new Error(`Nothing was sent: more than one paired person is called ${to}. Pass to: ${people(paired)}.`);
  return named[0]!;
}

/** What a notice about something asked on Telegram says about who asked (`askersChat`), for telegram_send's `to`; "" when it was the only person. */
export function whoAskedLine(chat: number | null, paired: readonly PairedUser[]): string {
  const u = paired.find(u => u.chatId === chat);
  if (!paired.length || paired.length === 1 && u) return "";
  if (paired.length === 1) return "\n\nWhoever asked for this isn't paired on Telegram any more, and someone else is: write nothing there. It's in Paseo.";
  const quoted = (text: string) => JSON.stringify(clipText(text.replace(/\s+/g, " ").trim(), 80));
  return `\n\n${u ? `Several people are on Telegram, and this is for one of them: pass to: ${quoted(called(u, paired))} to telegram_send.`
    : `Several people are on Telegram, and Follow-up doesn't know which of them asked for this. Tell only the one you know asked; if you don't know, write nothing there: it's in Paseo.`}`;
}
