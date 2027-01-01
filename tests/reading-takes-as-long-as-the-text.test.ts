// Invariant reading-takes-as-long-as-the-text. Invented data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bodyImageSources, writtenImages } from "../server/pr-images";
import { speaksOfActing } from "../server/their-word";
import { markedMessages, messageSender } from "../shared/message-sender";

/** The quickest of three, in ms. */
const ms = (read: () => unknown) => Math.min(...[1, 2, 3].map(() => { const at = performance.now(); read(); return performance.now() - at; }));
test("a message with a very long run of digits or blank lines is read at once", () => {
  for (const run of ["1", "\n"]) {
    const text = `Look at this\n${run.repeat(40_000)}x`;
    assert.deepEqual(messageSender(text), { kind: "developer", text });
    assert.ok(ms(() => messageSender(text)) < 150, "its sender");
    assert.ok(ms(() => markedMessages(text)) < 150, "its parts");
  }
});
test("a long question is read for what it asks at once", () => {
  const text = "the table in the report needs another column ".repeat(450);
  assert.equal(speaksOfActing(text), false);
  assert.equal(speaksOfActing(`${text} take back the approval from it`), true);
  assert.ok(ms(() => speaksOfActing(text)) < 1_000);
});
test("the images a text writes, in order", () => {
  const text = '![a](https://example.com/a.png "A") [b](c) ![d]( <e.png> ) <img alt="x" src="f.png?a=1&amp;b=2"> ![no] (g.png) <img alt="y"> <!-- ![h](h.png) --> <IMG src=\'i.png\'>![](j.png)';
  assert.deepEqual(writtenImages(text).map(i => i.src), ["https://example.com/a.png", "e.png", "f.png?a=1&amp;b=2", "h.png", "i.png", "j.png"]);
  assert.deepEqual(bodyImageSources(text), ["https://example.com/a.png", "e.png", "f.png?a=1&b=2", "i.png", "j.png"]);
});
