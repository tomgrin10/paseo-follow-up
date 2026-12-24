// a-formatter-is-built-once. 2026-12-23, a big install: every rebuild of Home's model wrote a clock per scheduled task
// with toLocaleTimeString, which builds a formatter per call: a seventh of Follow-up's own time while scrolling.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compareText, dateText, formattersBuilt } from "../shared/kept-intl";
import { clockLabel } from "../shared/task-trigger";
import { buildHome } from "../shared/home";
import { workspace } from "./fixtures";

const NOW = Date.parse("2026-12-23T08:00:00.000Z");
test("a-formatter-is-built-once: the text is what toLocaleString and localeCompare write", () => {
  const options: Intl.DateTimeFormatOptions[] = [{ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, { hour: "numeric", minute: "2-digit" }, { hour: "2-digit", minute: "2-digit", hour12: false }];
  const days: Intl.DateTimeFormatOptions[] = [{}, { weekday: "short" }, { month: "short", day: "numeric" }, { day: "numeric", month: "long", year: "numeric" }];
  for (const at of [NOW, NOW + 1, Date.parse("2026-07-01T23:59:59.000Z"), Date.parse("2026-03-27T00:00:00.000Z"), 0]) for (const timeZone of [undefined, "UTC", "Asia/Jerusalem", "America/New_York"]) for (const locale of ["en-GB", "en-US", "en-CA", [], undefined]) {
    const d = new Date(at);
    for (const o of options) assert.equal(dateText(d, locale, { ...o, timeZone }), d.toLocaleTimeString(locale, { ...o, timeZone }));
    for (const o of days) assert.equal(dateText(at, locale, { ...o, timeZone }), d.toLocaleDateString(locale, { ...o, timeZone }));
  }
  assert.equal(dateText(new Date("not a date"), "en-GB", {}), new Date("not a date").toLocaleDateString("en-GB", {}));
  const names = ["Billing 10", "billing 9", "Ärger", "Zeta", "", "Q17", "Q140"];
  for (const a of names) for (const b of names) for (const o of [{ numeric: true }, { sensitivity: "base", numeric: true }] as const) assert.equal(compareText(a, b, "en", o), a.localeCompare(b, "en", o));
});

test("a-formatter-is-built-once: one minute later the device's zone is read again", () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    const o = { hour: "2-digit", minute: "2-digit", second: "2-digit" } as const;
    dateText(NOW, [], o); const n = formattersBuilt();
    mock.timers.tick(59_000); dateText(NOW, [], o); assert.equal(formattersBuilt(), n);
    mock.timers.tick(1_000); dateText(NOW, [], o); assert.equal(formattersBuilt(), n + 1);
    mock.timers.setTime(NOW - 3_600_000); dateText(NOW, [], o); assert.equal(formattersBuilt(), n + 2, "a clock that stepped back never keeps one for longer");
  } finally { mock.timers.reset(); }
});

test("a-formatter-is-built-once: Home's model builds a handful, however many tasks have a time", () => {
  const timed = (n: number) => workspace({ id: `w${n}`, title: `Billing ${n}`, obligations: Array.from({ length: 20 }, (_, k) => ({ id: `t${n}-${k}`, title: `Check ledger ${k}`, status: "waiting", afterPrs: [], evidence: "", revision: 0, enable_follow_up: true, trigger: { event: "at", at: new Date(NOW + (n * 20 + k) * 60_000).toISOString() } })) as never });
  assert.equal(clockLabel(new Date(NOW + 60_000).toISOString(), NOW, "UTC"), "08:01");
  const before = formattersBuilt();
  buildHome({ rows: [], tracked: Array.from({ length: 30 }, (_, n) => timed(n)), paseo: [], now: NOW });
  assert.ok(formattersBuilt() - before <= 12, `${formattersBuilt() - before} formatters for 600 timed tasks`);
});

test("a-formatter-is-built-once: no code in the app builds a formatter per call", () => {
  // These keep their own (a map per zone), or only ask whether a zone exists or which one the device is in.
  const own = /new Intl\.DateTimeFormat\("en-US", \{ timeZone \}\)|formats\.set\(timeZone, f = new Intl|\{ f = new Intl\.DateTimeFormat|Intl\.DateTimeFormat\(\)\.resolvedOptions/;
  const bad = ["shared", "client"].flatMap(dir => (readdirSync(dir, { recursive: true }) as string[]).filter(f => /\.tsx?$/.test(f) && f !== "kept-intl.ts").flatMap(f => readFileSync(join(dir, f), "utf8").split("\n").flatMap((line, i) =>
    /^\s*(\*|\/\/|\/\*)/.test(line) ? [] : /\.toLocale(Date|Time)String\(|\.toLocaleString\((\[|undefined|"[\w-]+", ?\{)|Intl\.(DateTimeFormat|Collator)\(|\.localeCompare\([^()]*, ?\{/.test(line) && !own.test(line) ? [`${dir}/${f}:${i + 1}`] : [])));
  assert.deepEqual(bad, [], "use dateText, dateFormat or compareText (shared/kept-intl.ts)");
});
