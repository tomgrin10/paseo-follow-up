import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { secretLifetimeMs, type SecretLifetime } from "../shared/secret-requests";
import type { SecretBlock } from "../shared/cards";
import { MAX_VALUE_BYTES, inside, usageLines, validateValue, type SecretStore } from "./secret-core/index";

/**
 * The agent gives the developer a secret it made (docs/cards.md#a-secret, invariant 1020): a show_card block
 * `{ type: "secret", name, from }`. At show_card the worker reads `from` once, writes the value through the kit's store
 * (`source: "agent-made"`, owned by the workspace and agent) and keeps only the ref on the card. The value is read again
 * only by `follow.secret-reveal`, for the one client that pressed the eye or Copy.
 *
 * Nothing here logs, keeps or returns the value except `reveal`'s answer. Errors name the secret and the path, never the
 * file's contents.
 */
export type SecretGiving = {
  store: SecretStore;
  lifetime(): Promise<SecretLifetime>;
  /** A secret was written: the guard installs its hook while one exists. */
  written?(): void;
  /** Folders a given secret may come from besides the workspace's (default: the system temp folder and /tmp). */
  temp?: readonly string[];
  now?: () => number;
};

const real = (p: string) => realpath(p).catch(() => null);

/**
 * Reads the file an agent named, under the rules: a regular file (never a link, never one with a second hard link),
 * the caller's own, 64 KiB or less, UTF-8, inside the workspace's folder or the temp folder and never inside the store.
 * The value comes back only to be written to the store; a refusal names the path, never what the file holds.
 */
export async function readGiven(name: string, from: string, root: string, giving: Pick<SecretGiving, "store" | "temp">): Promise<string> {
  const abs = isAbsolute(from) ? resolve(from) : resolve(root, from);
  const refuse = (why: string) => new Error(`${name}: ${from} ${why}`);
  const link = await lstat(abs).catch(() => null);
  if (!link) throw refuse("doesn't exist");
  if (link.isSymbolicLink()) throw refuse("is a symlink; write the value to a plain file");
  if (!link.isFile()) throw refuse("isn't a regular file");
  const at = await real(abs);
  const places = (await Promise.all([root, ...(giving.temp ?? [tmpdir(), "/tmp"])].map(real))).filter((p): p is string => !!p);
  if (!at || !places.some(p => inside(p, at))) throw refuse("is outside the workspace's folder and the temp folder");
  const store = await real(giving.store.root);
  if (store && inside(store, at)) throw refuse("is already in the secret store");
  const handle = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
  if (!handle) throw refuse("can't be read");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.ino !== link.ino || info.dev !== link.dev) throw refuse("changed while it was read");
    if (info.nlink > 1) throw refuse("has another hard link; write the value to a new file");
    if (typeof process.getuid === "function" && info.uid !== process.getuid()) throw refuse("belongs to another user");
    if (info.size > MAX_VALUE_BYTES) throw refuse(`is over ${MAX_VALUE_BYTES / 1024} KiB`);
    const bytes = await handle.readFile();
    if (bytes.length > MAX_VALUE_BYTES) throw refuse(`is over ${MAX_VALUE_BYTES / 1024} KiB`);
    let value: string;
    try { value = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw refuse("isn't UTF-8 text"); }
    // `openssl rand -base64 24 > file` ends the one line with a newline; the secret is the line.
    if (/^[^\n]*\n$/.test(value)) value = value.replace(/\r?\n$/, "");
    const valid = validateValue(value);
    if ("error" in valid) throw new Error(`${name}: ${valid.error}`);
    return value;
  } finally { await handle.close(); }
}

/** Gives one secret: read, written to the store, and the ref the card keeps. */
export async function giveSecret(giving: SecretGiving, owner: { workspaceId: string; agentId: string }, block: { id: string; name: string; from: string }, root: string): Promise<SecretBlock> {
  const value = await readGiven(block.name, block.from, root, giving);
  let ref;
  try {
    ref = await giving.store.write({ name: block.name, value, owner, ttlMs: secretLifetimeMs(await giving.lifetime()), source: "agent-made" });
  } catch (error) {
    throw new Error(`Couldn't store ${block.name}: ${error instanceof Error ? error.message.split("\n")[0] : "the file couldn't be written"}.`);
  }
  return { type: "secret", id: block.id, name: block.name, ref: { id: ref.id, path: ref.path, expiresAt: ref.expiresAt } };
}

/** The reply's note for a given secret: where it is now, to delete the agent's copy, and how to use it by path. */
export function givenNote(block: SecretBlock, from: string): string {
  const quoted = /^[\w./-]+$/.test(from) ? from : `'${from.replaceAll("'", "'\\''")}'`;
  return [
    `${block.name} is now in the secret store at ${block.ref.path} (0600); the card shows it hidden until the developer reveals or copies it.`,
    `Delete your copy now: rm ${quoted}`,
    ...usageLines(block.ref.path),
  ].join(" ");
}

export type Revealed = { state: "shown"; name: string; value: string } | { state: "expired"; name: string };

/**
 * `follow.secret-reveal`: the value read from the store at this moment, for the one client that asked. Expired when the
 * store no longer has it (its lifetime ran out, or its workspace was archived).
 */
export async function reveal(store: SecretStore, block: SecretBlock, now = Date.now()): Promise<Revealed> {
  const ref = await store.get(block.ref.id);
  if (!ref || ref.expiresAt <= now || ref.name !== block.name) return { state: "expired", name: block.name };
  const path = join(store.root, ref.id, ref.name);
  if (ref.path !== path) return { state: "expired", name: block.name };
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
  if (!handle) return { state: "expired", name: block.name };
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_VALUE_BYTES) throw new Error(`${block.name} can't be read.`);
    return { state: "shown", name: block.name, value: await handle.readFile("utf8") };
  } finally { await handle.close(); }
}

/** Every secret block of a card marked expired when the store no longer has it (`live`: the store's ids now). */
export function markExpired<B extends { type: string }>(blocks: readonly B[], live: ReadonlySet<string>, now: number): B[] {
  return blocks.map(b => {
    if (b.type !== "secret") return b;
    const s = b as unknown as SecretBlock;
    return (!live.has(s.ref.id) || s.ref.expiresAt <= now ? { ...s, expired: true } : s) as unknown as B;
  });
}
