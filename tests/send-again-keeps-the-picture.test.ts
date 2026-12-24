// an-image-alone-is-enough: Send again on an answer another plugin still shows open sends what the developer sent, its
// picture included. The queue clears its own copy once the first send is delivered, so the second one takes the copy
// kept for the answered card. Before, the words went alone: "The answer is the attached image." with no image.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { fileTempDir, rm, testStore, trackPersistence } from "./support/store-temp-dir";
import { FakeTimers } from "./support/fake-timers";
import { clock, workspace } from "./fixtures";
import { OTHER } from "../shared/questions";
import { outsideRunSchema } from "../shared/outside-run";
import { Engine } from "../server/engine";
import { ImageStore } from "../server/image-store";
import { MessageQueue } from "../server/message-queue";
import { Store } from "../server/store";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const upload = (name: string) => ({ name, mimeType: "image/png" as const, data: PNG });

async function setup(t: { after(f: () => unknown): void }) {
  const root = fileTempDir("follow-send-again-"); t.after(() => rm(root, { recursive: true, force: true }));
  const at = new Date(clock - 60_000).toISOString();
  const store = testStore(Store, root), images = new ImageStore(root);
  const outsideRun = outsideRunSchema.parse({ plugin: "Progress", title: "Ferry map", done: 0, total: 1, startedAt: at, updatedAt: at,
    asks: [{ id: "Q1", title: "Which map?", question: "Which map goes on the pier sign?", options: [], askedBy: "main-agent", askedAt: at }] });
  await store.mutate(s => { s.workspaces.push(workspace({ outsideRun })); });
  const engine = new Engine(store, { observe: async () => new Map() } as never, { observe: async () => ({ busy: false, reason: null, archived: false }), send: async () => undefined, label: async () => undefined } as never, () => clock + timers.now);
  const sent: { text: string; pictures: string[] }[] = [], timers = new FakeTimers();
  const queue = trackPersistence(root, new MessageQueue(root, { deliverTo: async (target, text, _id, _by, pictures) => { sent.push({ text, pictures: (pictures ?? []).map(p => p.data) }); return target.recipients[0]!; }, arrived: async () => true }, { writeMs: 0, images }));
  queue.timers = timers; queue.now = () => clock + timers.now; queue.quietMs = 0; queue.capMs = 0;
  await queue.load(); engine.attachQueue(queue); engine.answerPictures = images;
  t.after(async () => { queue.stop(); await queue.writer.flush().catch(() => undefined); await store.flush(); });
  /** The developer's answer goes out, and the agent's next turn ends with Progress still showing the ask open. */
  const answered = async (words: string | undefined, ...names: string[]) => {
    const refs = await images.save(names.map(upload)); await images.keep(refs);
    await engine.answer("workspace", "Progress Q1", OTHER, words, "send", undefined, refs);
    await engine.idle(); await back();
    return refs;
  };
  const back = async () => { timers.now += 1_000; engine.outsideTurnStarted("main-agent"); await engine.outsideTurnEnded("main-agent"); };
  const again = async () => { await engine.answer("workspace", "Progress Q1", OTHER, undefined, "resend"); await engine.idle(); };
  const record = async () => (await store.snapshot()).workspaces[0]!.outsideAnswers![0]!.answer;
  return { images, sent, answered, back, again, record };
}

test("Send again on a Progress answer sends its picture too, every time", async t => {
  const { images, sent, answered, back, again, record } = await setup(t);
  const [ref] = await answered(undefined, "pier-map.png");
  assert.deepEqual(await readdir(images.dir), [], "the queue's own copy went with the first send");
  await again(); await back(); await again();
  assert.deepEqual(sent, Array.from({ length: 3 }, () => ({ text: "Q1: The answer is the attached image.", pictures: [PNG] })));
  assert.deepEqual((await record()).images, [ref]);
  assert.equal((await images.answerImage(ref!)).data, PNG, "the answered card still shows it");
  assert.deepEqual(await readdir(images.dir), [], "nothing is left behind");
});

test("a picture that is no longer kept: words still go, and our line never goes without its image", async t => {
  const words = await setup(t);
  await words.images.drop(await words.answered("The one with the night boat", "pier-map.png"));
  await words.again();
  assert.deepEqual(words.sent.at(-1), { text: "Q1: The one with the night boat", pictures: [] });
  assert.equal((await words.record()).images, undefined);
  const some = await setup(t);
  await some.images.drop((await some.answered(undefined, "pier-map.png", "boat-map.png")).slice(1));
  await some.again();
  assert.deepEqual(some.sent.at(-1), { text: "Q1: The answer is the attached image.", pictures: [PNG] });
  const none = await setup(t);
  await none.images.drop(await none.answered(undefined, "pier-map.png"));
  await assert.rejects(none.again(), /no longer kept, so nothing was sent/);
  assert.equal(none.sent.length, 1);
  assert.equal((await none.record()).delivery.state, "sent", "the answer stays as it was");
});
