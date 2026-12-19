import { open } from "node:fs/promises";
import { sniffImageType } from "../shared/images";
import { resolveInside } from "./cards";
import type { TgUpload } from "./telegram-api";

/**
 * telegram_send's images (docs/channels.md#outbound, invariant 1077): each a path in the sender's own folder or a
 * card picture by its hash, read into bytes for an upload. A picture that can't be read is named (`missing`), never
 * thrown: the send goes on with the rest and the developer is told what didn't come (a note, never a silent drop).
 */
export type PictureInput = { path?: string; hash?: string; caption?: string };
/** A picture ready to upload, or the reason it can't be. */
export type OutPicture = (TgUpload & { caption?: string }) | { missing: string; name: string; caption?: string };

/** Telegram's limit for a photo upload. */
export const PHOTO_BYTES = 10 * 1024 * 1024;

export async function loadPictures(items: readonly PictureInput[], o: {
  /** The sender's folder; null (the Assistant) takes card pictures only. */
  root: string | null;
  /** A card picture's copy by its hash, or null when no card shows it. */
  cardFile: (hash: string) => Promise<{ path: string; name: string } | null>;
}): Promise<OutPicture[]> {
  return Promise.all(items.map(async item => {
    const caption = item.caption ? { caption: item.caption } : {};
    const label = item.path ?? item.hash ?? "picture";
    const name = label.split(/[\\/]/).pop() || label;
    const missing = (why: string): OutPicture => ({ missing: why, name, ...caption });
    let abs: string;
    if (item.hash) {
      const found = await o.cardFile(item.hash);
      if (!found) return missing(`${item.hash} isn't a picture on any card`);
      abs = found.path;
      return read(abs, found.name, item.hash, caption, missing);
    }
    if (!item.path) return missing("an image needs a path or a card picture's hash");
    if (o.root === null) return missing(`${item.path}: you have no folder here; pass a card picture's hash instead`);
    const found = await resolveInside(o.root, item.path);
    if (!found.ok) return missing(found.reason.replace("outside the workspace", "outside your folder"));
    return read(found.abs, name, item.path, caption, missing);
  }));
}

async function read(abs: string, name: string, label: string, caption: { caption?: string }, missing: (why: string) => OutPicture): Promise<OutPicture> {
  const handle = await open(abs, "r").catch(() => null);
  if (!handle) return missing(`${label} can't be read`);
  try {
    const { size } = await handle.stat();
    if (size > PHOTO_BYTES) return missing(`${label} is over ${PHOTO_BYTES / 1024 / 1024} MB, Telegram's limit for a picture`);
    const bytes = new Uint8Array(await handle.readFile());
    // The first bytes say what it is; its name never does.
    const mime = sniffImageType(bytes.subarray(0, 16));
    if (!mime) return missing(`${label} isn't a PNG, JPEG, GIF or WebP picture`);
    return { bytes, name, mime, ...caption };
  } finally { await handle.close(); }
}
