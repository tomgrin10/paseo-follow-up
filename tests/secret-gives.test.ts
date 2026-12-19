import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Cards, CardsStore } from "../server/cards";
import { createSecretStore } from "../server/secret-core/index";
import { markExpired } from "../server/secret-gives";
import { CARD_LIMITS, cardAsInput, showInputSchema } from "../shared/cards";
import { PARITY } from "../server/agent-parity";
import { trackPersistence, tempDir } from "./support/store-temp-dir";

// The agent gives the developer a secret it made (docs/cards.md#a-secret, invariant 1020): a show_card block
// `{type: "secret", name, from}` moves the value into the secret store; the card keeps the ref; the eye and Copy read it
// through follow.secret-reveal for the one client. The value never reaches a card record, a log, a reply or an error.

async function setup(t: { after(fn: () => Promise<void> | void): void }, opts: { temp?: string[] } = {}) {
  const dir = await tempDir(t, "secret-gives-");
  const data = join(dir, "data"), ws = join(dir, "ws"), root = join(dir, "paseo", "secrets");
  await mkdir(ws, { recursive: true }); await mkdir(data, { recursive: true });
  const secrets = createSecretStore({ root });
  const cards = new Cards(trackPersistence(data, new CardsStore(data)), data);
  let written = 0;
  cards.setSecretGiving({ store: secrets, lifetime: async () => "7d", written: () => { written++; }, temp: opts.temp ?? [] });
  return { dir, data, ws, root, secrets, cards, author: { agentId: "agent-main", title: "Build agent", root: ws }, written: () => written };
}

/** Everything the console printed while `run` ran. */
async function captured<T>(run: () => Promise<T>): Promise<{ out: T | Error; printed: string }> {
  const lines: string[] = [];
  const keep = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const k of Object.keys(keep) as (keyof typeof keep)[]) console[k] = (...args: unknown[]) => { lines.push(args.map(a => a instanceof Error ? `${a.message}\n${a.stack}` : typeof a === "string" ? a : JSON.stringify(a)).join(" ")); };
  try { return { out: await run().catch(e => e as Error), printed: lines.join("\n") }; } finally { Object.assign(console, keep); }
}

async function allText(dir: string): Promise<{ path: string; text: string }[]> {
  const out: { path: string; text: string }[] = [];
  const walk = async (d: string) => { for (const e of await readdir(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) await walk(p); else if (e.isFile()) out.push({ path: p, text: await readFile(p, "utf8").catch(() => "") }); } };
  await walk(dir);
  return out;
}

test("a given secret's value reaches only its store file and the one client that pressed reveal (a random canary)", async t => {
  const { dir, data, ws, secrets, cards, author, written } = await setup(t);
  const canary = `sk_test_canary_${randomUUID()}`;
  await writeFile(join(ws, "pw.txt"), `${canary}\n`);
  const shown = await captured(() => cards.show("w1", author, { id: "pw", title: "New staging password", blocks: [
    { type: "text", md: "Rotated the staging password." },
    { type: "secret", name: "STAGING_DB_PASSWORD", from: "pw.txt" },
  ] }));
  assert.ok(!(shown.out instanceof Error), String(shown.out));
  assert.equal(written(), 1, "the guard hears a secret was written");
  const reply = JSON.stringify(shown.out);
  assert.ok(!reply.includes(canary), "the reply never carries the value");
  assert.match(reply, /STAGING_DB_PASSWORD is now in the secret store at .*STAGING_DB_PASSWORD/, "the reply names the store path");
  assert.match(reply, /Delete your copy now: rm pw\.txt/, "and tells the agent to delete its copy");
  assert.ok(!shown.printed.includes(canary), "nothing logged it");

  const card = (await cards.list("w1")).cards[0]!;
  const block = card.blocks[1]!;
  assert.equal(block.type, "secret");
  assert.ok(!JSON.stringify(card).includes(canary), "the card keeps the ref, never the value");
  assert.deepEqual(Object.keys(block).sort(), ["id", "name", "ref", "type"]);
  const back = await cards.show("w1", author, { id: "pw" });
  assert.ok(!JSON.stringify(back).includes(canary), "the read-back never carries it");

  // The eye: the value for this one call, read from the store file now.
  const revealed = await captured(() => cards.revealSecret("w1", "pw", block.id));
  assert.deepEqual(revealed.out, { state: "shown", name: "STAGING_DB_PASSWORD", value: canary }, "the trailing newline of a one-line file is dropped");
  assert.ok(!revealed.printed.includes(canary));

  // Every file Follow-up or the store wrote: only the secret's own file holds it.
  await writeFile(join(ws, "pw.txt"), "deleted by the agent");
  const holders = (await allText(dir)).filter(f => f.text.includes(canary)).map(f => f.path);
  assert.deepEqual(holders, [(block as { ref: { path: string } }).ref.path]);
  assert.equal(((await stat(holders[0]!)).mode & 0o777), 0o600);
  const ref = await secrets.get((block as { ref: { id: string } }).ref.id);
  assert.equal(ref?.source, "agent-made");
  assert.deepEqual(ref?.owner, { workspaceId: "w1", agentId: "agent-main" });
  void data;
});

test("a refusal never quotes the file, and a refused card leaves no secret behind", async t => {
  const { dir, ws, secrets, cards, author } = await setup(t);
  const canary = `sk_test_canary_${randomUUID()}`;
  const errors: string[] = [];
  const refused = async (input: unknown) => { const r = await captured(() => cards.show("w1", author, input)); assert.ok(r.out instanceof Error, "refused"); errors.push(r.out.message, r.printed); return r.out.message; };

  await writeFile(join(ws, "big.txt"), canary + "x".repeat(70 * 1024));
  assert.match(await refused({ id: "a", title: "A", blocks: [{ type: "secret", name: "BIG", from: "big.txt" }] }), /BIG: big\.txt is over 64 KiB/);
  await writeFile(join(ws, "bin.txt"), Buffer.concat([Buffer.from(canary), Buffer.from([0xff, 0xfe])]));
  assert.match(await refused({ id: "a", title: "A", blocks: [{ type: "secret", name: "BIN", from: "bin.txt" }] }), /isn't UTF-8 text/);
  await writeFile(join(ws, "nul.txt"), `${canary}\0`);
  assert.match(await refused({ id: "a", title: "A", blocks: [{ type: "secret", name: "NUL", from: "nul.txt" }] }), /NUL byte/);
  // A secret written, then a later block refused: the secret goes again.
  await writeFile(join(ws, "ok.txt"), canary);
  await refused({ id: "a", title: "A", blocks: [{ type: "secret", name: "FIRST", from: "ok.txt" }, { type: "secret", name: "SECOND", from: "missing.txt" }] });
  assert.deepEqual(await secrets.list(), [], "the first secret was deleted with the refusal");
  for (let i = 0; i < CARD_LIMITS.cards; i++) await cards.show("w1", author, { id: `c${i}`, title: `Card ${i}`, blocks: [{ type: "text", md: "x" }] });
  assert.match(await refused({ id: "full", title: "Full", blocks: [{ type: "secret", name: "CAPPED", from: "ok.txt" }] }), /12 cards/);
  assert.deepEqual(await secrets.list(), [], "a cap refusal leaves no secret either");

  assert.ok(errors.every(e => !e.includes(canary)), "no refusal or log quotes the value");
  const holders = (await allText(dir)).filter(f => f.text.includes(canary)).map(f => f.path.slice(ws.length + 1));
  assert.deepEqual(holders.sort(), ["big.txt", "bin.txt", "nul.txt", "ok.txt"], "only the agent's own files hold it");
});

test("from is a plain file of the agent's own, inside the workspace or the temp folder: no links, nothing else", async t => {
  const { dir, ws, root, cards, author } = await setup(t);
  const outside = join(dir, "home", ".ssh"); await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "id_acme"), "sk_test_example123");
  await symlink(join(outside, "id_acme"), join(ws, "link.txt"));
  await link(join(outside, "id_acme"), join(ws, "hard.txt"));
  const block = (from: string) => ({ id: "x", title: "X", blocks: [{ type: "secret", name: "KEY", from }] });
  await assert.rejects(cards.show("w1", author, block(join(outside, "id_acme"))), /outside the workspace's folder and the temp folder/);
  await assert.rejects(cards.show("w1", author, block("../home/.ssh/id_acme")), /outside the workspace's folder/);
  await assert.rejects(cards.show("w1", author, block("link.txt")), /is a symlink/);
  await assert.rejects(cards.show("w1", author, block("hard.txt")), /another hard link/);
  await assert.rejects(cards.show("w1", author, block("nope.txt")), /doesn't exist/);
  await assert.rejects(cards.show("w1", author, block(".")), /isn't a regular file/);
  // The temp folder counts when it is one of the places.
  const temp = join(dir, "tmp"); await mkdir(temp); await writeFile(join(temp, "acme-pw.txt"), "sk_test_example123\n");
  await assert.rejects(cards.show("w1", author, block(join(temp, "acme-pw.txt"))), /outside/);
  const withTemp = new Cards(trackPersistence(join(dir, "data2"), new CardsStore(join(dir, "data2"))), join(dir, "data2"));
  withTemp.setSecretGiving({ store: createSecretStore({ root }), lifetime: async () => "1d", temp: [temp] });
  const out = await withTemp.show("w1", author, block(join(temp, "acme-pw.txt")));
  assert.equal(out.shown, true);
  // A store file is never a source (it would be shown twice); its read-back path is the one exception, below.
  const path = ((await withTemp.list("w1")).cards[0]!.blocks[0] as { ref: { path: string } }).ref.path;
  await assert.rejects(cards.show("w1", author, block(path)), /outside|secret store/);
});

test("read back and shown again it keeps the same secret; expired once the store drops it", async t => {
  const { ws, secrets, cards, author } = await setup(t);
  await writeFile(join(ws, "pw.txt"), "sk_test_example123");
  await cards.show("w1", author, { id: "pw", title: "Password", blocks: [{ type: "secret", id: "s", name: "STAGING_DB_PASSWORD", from: "pw.txt" }] });
  const card = (await cards.list("w1")).cards[0]!;
  const input = cardAsInput(card);
  assert.ok(showInputSchema.safeParse(input).success, "the read-back is valid show_card input");
  assert.equal((input.blocks[0] as { from: string }).from, (card.blocks[0] as { ref: { path: string } }).ref.path);
  await cards.show("w1", author, { ...input, title: "Password (renamed)" });
  assert.equal((await secrets.list()).length, 1, "nothing new written");
  assert.deepEqual((await cards.list("w1")).cards[0]!.blocks, card.blocks);

  const ref = (card.blocks[0] as { ref: { id: string; expiresAt: number } }).ref;
  assert.deepEqual(markExpired(card.blocks, new Set([ref.id]), Date.now()), card.blocks);
  await secrets.remove(ref.id);
  assert.deepEqual(await cards.revealSecret("w1", "pw", "s"), { state: "expired", name: "STAGING_DB_PASSWORD" });
  assert.equal((markExpired(card.blocks, new Set(), Date.now())[0] as { expired?: boolean }).expired, true);
  assert.equal((markExpired(card.blocks, new Set([ref.id]), ref.expiresAt + 1)[0] as { expired?: boolean }).expired, true, "past its lifetime too");
  await assert.rejects(cards.revealSecret("w1", "pw", "nope"), /isn't on any card/);
  await assert.rejects(cards.revealSecret("w2", "pw", "s"), /isn't on any card/, "only the card's own workspace reveals it");
});

test("reveal is the developer's alone: no agent tool returns a value (PARITY exempt)", () => {
  const entry = PARITY["follow.secret-reveal"];
  assert.ok(entry && "exempt" in entry, "follow.secret-reveal has a PARITY exemption");
  assert.match((entry as { exempt: string }).exempt, /invariant 930/);
});

test("the eye and Copy explain themselves on hover, and Copy confirms on the button (2026-12-17, Tom: every icon explained on hover)", async () => {
  const { englishText } = await import("../shared/i18n");
  const s = englishText().cards.secret as Record<string, string>;
  assert.equal(s.showTip, "Show value");
  assert.equal(s.hideTip, "Hide value");
  assert.equal(s.copyTip, "Copy value");
  assert.equal(s.copied, "Copied", "the button's own confirmation");
  const { readFile } = await import("node:fs/promises");
  const block = await readFile(join(import.meta.dirname, "../client/secret-block.tsx"), "utf8");
  // The repo's hover title (IconButton, Catch up's Tip): set on a wrapping web View, since react-native-web drops `title`.
  assert.match(block, /setAttribute\?\.\("title", tip\)/, "each button's wrapper carries its hover title");
  assert.match(block, /const eyeTip = tr\(shown \? "cards\.secret\.hideTip" : "cards\.secret\.showTip"\), copyTip = tr\("cards\.secret\.copyTip"\)/, "the eye's tip follows what it will do");
  assert.match(block, /COPIED_MS = 1500/, "Copied shows on the button for about 1.5 s");
  assert.doesNotMatch(block, /notice\(/, "no toast repeating what the button already says");
});
