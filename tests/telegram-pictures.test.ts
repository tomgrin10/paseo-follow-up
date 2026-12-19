import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadPictures, PHOTO_BYTES } from "../server/telegram-pictures";
import { tempDir } from "./support/store-temp-dir";

// telegram_send's images (1077, #1076): a path in the sender's folder, or a card picture by its hash. Invented files.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

test("pictures (1077, #1076): paths read inside the sender's folder, card hashes from the cards media store; anything else is named, never thrown", async t => {
  const root = await tempDir(t, "tg-pic-");
  const work = join(root, "work");
  const media = join(root, "cards-media");
  await mkdir(join(work, "icons"), { recursive: true }); await mkdir(media);
  await writeFile(join(work, "icons", "round.png"), PNG);
  await writeFile(join(work, "notes.txt"), "not a picture");
  await writeFile(join(root, "outside.png"), PNG);
  await symlink(join(root, "outside.png"), join(work, "escape.png"));
  await writeFile(join(media, "ab12.jpg"), JPEG);
  const cardFile = async (hash: string) => hash === "ab12" ? { path: join(media, "ab12.jpg"), name: "square.jpg" } : null;

  const got = await loadPictures([
    { path: "icons/round.png", caption: "A: round" },
    { hash: "ab12", caption: "B: square" },
    { path: "notes.txt" },
    { path: "escape.png" },
    { path: "gone.png" },
    { hash: "ffff" },
  ], { root: work, cardFile });
  assert.equal(got.length, 6);
  assert.deepEqual(got[0], { bytes: new Uint8Array(PNG), name: "round.png", mime: "image/png", caption: "A: round" });
  assert.deepEqual(got[1], { bytes: new Uint8Array(JPEG), name: "square.jpg", mime: "image/jpeg", caption: "B: square" });
  assert.match((got[2] as { missing: string }).missing, /notes\.txt isn't a PNG, JPEG, GIF or WebP picture/);
  assert.match((got[3] as { missing: string }).missing, /escape\.png is outside your folder/);
  assert.match((got[4] as { missing: string }).missing, /gone\.png: no such file/);
  assert.match((got[5] as { missing: string }).missing, /ffff isn't a picture on any card/);

  // No folder (the Assistant): only card pictures.
  const assistant = await loadPictures([{ path: "icons/round.png" }, { hash: "ab12" }], { root: null, cardFile });
  assert.match((assistant[0] as { missing: string }).missing, /pass a card picture's hash instead/);
  assert.equal((assistant[1] as { mime: string }).mime, "image/jpeg");
});

test("pictures (1077, #1076): a picture over Telegram's 10 MB photo limit is named, not uploaded", async t => {
  const root = await tempDir(t, "tg-pic-big-");
  const big = new Uint8Array(PHOTO_BYTES + 1); big.set(PNG);
  await writeFile(join(root, "huge.png"), big);
  const [got] = await loadPictures([{ path: "huge.png" }], { root, cardFile: async () => null });
  assert.match((got as { missing: string }).missing, /huge\.png is over 10 MB/);
});
