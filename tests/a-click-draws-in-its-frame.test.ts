import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createElement, useLayoutEffect } from "react";
import { InItsFrame } from "../client/in-its-frame";

/**
 * a-click-draws-in-its-frame (2026-12-21 click-timing audit, task ead72c6f): Home's first row select drew nothing for
 * ~165 ms (the phone's tap ~190-250 ms) while the whole detail pane mounted in the click's own frame. The pick now
 * commits a cheap first frame and mounts the rest right after.
 */
test("a-click-draws-in-its-frame: a pick commits `first` before the whole renders, then the whole", async () => {
  const { create, act } = await import("react-test-renderer" as string);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const log: string[] = [];
  const First = ({ k }: { k: string }) => { useLayoutEffect(() => { log.push(`first:${k}`); }, [k]); return createElement("title", null, k); };
  const Heavy = ({ k }: { k: string }) => { log.push(`render-whole:${k}`); useLayoutEffect(() => { log.push(`whole:${k}`); }, [k]); return createElement("pane", null, "whole"); };
  const Probe = ({ k }: { k: string }) => createElement(InItsFrame, { key: k, first: createElement(First, { k }), children: () => createElement(Heavy, { k }) });
  let r: any;
  await act(async () => { r = create(createElement(Probe, { k: "a" }), { unstable_isConcurrent: true }); });
  assert.deepEqual(log, ["first:a", "render-whole:a", "whole:a"], "the first frame is committed before the whole even renders");
  assert.match(JSON.stringify(r.toJSON()), /whole/);
  log.length = 0;
  await act(async () => { r.update(createElement(Probe, { k: "b" })); });
  assert.deepEqual(log, ["first:b", "render-whole:b", "whole:b"], "each new pick draws its first frame again");
  await act(async () => { r.unmount(); });
});

test("a-click-draws-in-its-frame: Home's detail pane mounts only through InItsFrame", async () => {
  const src = await readFile(new URL("../client/home.tsx", import.meta.url), "utf8");
  const mounts = [...src.matchAll(/<DetailPane\b/g)].length;
  assert.equal(mounts, 1, "one mount site, inside PaneInItsFrame");
  assert.match(src, /function PaneInItsFrame[\s\S]{0,1200}<InItsFrame[\s\S]{0,1200}<DetailPane \{\.\.\.props\} \/>/);
  assert.match(src, /\? <PaneInItsFrame key=\{current\.key\}/);
});
