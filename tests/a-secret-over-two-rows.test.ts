import test from "node:test";
import assert from "node:assert/strict";
import { KEPT_LINES, withoutSecrets, withoutSecretsInTurns } from "../shared/terminal-output";

/** What a terminal this wide shows of some lines, as Paseo hands it over: cut at the width, spaces at a row's end gone. Every value is made up. */
const drawn = (text: string, cols: number): string[] => text.split("\n").flatMap(line => { const rows: string[] = []; for (let at = 0; at < line.length || !at; at += cols) rows.push(line.slice(at, at + cols).trimEnd()); return rows; });
const shown = (rows: string[], cols?: number) => withoutSecrets(rows.join("\n"), cols).split("\n");
let seed = 7; const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const made = (n: number, of = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789") => Array.from({ length: n }, () => of[Math.floor(next() * of.length)]).join("");
/** Every row but the words around it is left out: nothing of the value can be read, and no other word is gone. */
function gone(line: string, value: string, cols: number, before: string, after: string) {
  const out = shown(["first", ...drawn(line, cols), "last"], cols), all = out.join("\n"), why = `${cols} wide: ${line.slice(0, 90)}\n${all}`;
  assert.equal(all.replaceAll("<secret>", "").replace(/[\s"]/g, ""), `first${before}${after}last`.replace(/[\s"]/g, ""), why);
  for (let i = 0; i + 5 <= value.length; i++) assert.ok(!all.includes(value.slice(i, i + 5)), why);
}
const words = (n: number) => "kiln shelf ".repeat(20).slice(0, n).replace(/\s$/, "-") + " ";

test("a short value is left out wherever the edge falls in it", () => {
  const cols = 60;
  for (const [name, value, end] of [["", "AKIAQ7ZK2M9XW4RT8LBP", ""], ["", `ghp_${made(36)}`, ""], ["", made(32, "0123456789abcdef"), ""], ["API_TOKEN=", "k7Qz2mX9pL4w", ""], ["Bearer ", made(40), ""], ['DB_PASSWORD="', "ember-7Qz2mX9p", '"']])
    for (let at = 1; at < cols; at++) {
      const before = `${words(at)}${name}`, all = `${before}${value}${end} then done`, rows = drawn(all, cols);
      // Only where the row is full: a space at its end isn't handed over, so nothing tells that it goes on.
      if (rows[0]!.length === cols) gone(all, value!, cols, before, `${end} then done`);
    }
});

test("an address with a password is left out when its @ is on a later row", () => {
  for (const cols of [60, 80]) for (const password of ["hunter2Kiln", "correct-horse-battery-staple", made(200), `${made(90)}!${made(700)}`]) for (let at = 1; at < cols; at++) {
    const address = `https://ann:${password}@kiln.example.com/shop`; gone(`${words(at)}${address} then done`, password, cols, words(at), " then done");
  }
});

test("the last short piece of a long value is left out too, and a private key on one line or with its first line cut", () => {
  const lines = Array.from({ length: 26 }, () => made(64)), pem = `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----`, flat = pem.replaceAll("\n", "\\n");
  for (const cols of [60, 80, 90]) for (const value of [made(203), made(1_503), made(203, "0123456789abcdef"), `eyJ${made(33)}.eyJ${made(117)}.${made(43)}`, `eyJ${made(33)}.eyJ${made(600)}.${made(256)}`])
    for (const name of ["", "the token is ", "TOKEN="]) gone(`${name}${value}`, value, cols, name === "TOKEN=" ? "" : name, ""); // A line that is one long word goes whole, as in one row.
  // One that ends right at the edge: nothing tells whether the next row's first word belongs to it, so that goes too.
  const fills = made(40); assert.deepEqual(shown([fills, "done here"], 40), ["<secret>", "<secret> here"]);
  for (let at = 0; at < 80; at++) { const out = shown(["first", ...drawn(`${at ? words(at) : ""}${flat} ok`, 80), "last"], 80).join("\n"); for (const l of lines) for (let i = 0; i + 6 <= 64; i += 6) assert.ok(!out.includes(l.slice(i, i + 6)), `one line, from column ${at}`); assert.match(out, /^first\n[\s\S]*<secret>[\s\S]*o\n?k\nlast$/); }
  // Its first line is 27 characters: narrower than that it is cut, and so is every line under it.
  for (const cols of [20, 26, 28, 40, 70]) assert.deepEqual(shown(["first", ...drawn(pem, cols), "last"], cols), ["first", "<secret>", "last"], `${cols} wide`);
});

test("what a row shows by itself is left out at any width, also under a full row", () => {
  assert.deepEqual(shown([`GITHUB_TOKEN=ghp_${made(36)}`, "API_TOKEN=k7Qz2mX9pL4w", "done"], 53), ["GITHUB_TOKEN=<secret>", "<secret>_TOKEN=<secret>", "done"]);
  const names = ["API_TOKEN=", "DB_PASSWORD=", "export GH_TOKEN=", "api_key: ", "Authorization: Bearer ", "https://ann:", '"SIGN_SECRET": "'];
  const seen = (out: string, value: string) => { for (let i = 0; i + 7 <= value.length; i++) if (out.includes(value.slice(i, i + 7))) return true; return false; };
  for (let n = 0; n < 1_500; n++) {
    const cols = 30 + Math.floor(next() * 90), values: string[] = [], lines: string[] = [];
    for (let k = 0; k < 4; k++) {
      const name = names[Math.floor(next() * names.length)]!, end = name.startsWith("https") ? "@kiln.example.com/shop" : name.endsWith('"') ? '",' : "";
      // Two of three end right at the edge, of the first row or the second.
      const size = k % 3 ? cols * (1 + k % 2) - name.length - end.length : 12 + Math.floor(next() * 30); if (size < 12) continue;
      values.push(made(size)); lines.push(name + values.at(-1) + end);
    }
    const rows = drawn(lines.join("\n"), cols), alone = shown(rows).join(""), out = shown(rows, cols).join("");
    for (const value of values) if (!seen(alone, value)) assert.ok(!seen(out, value), `${cols} wide:\n${rows.join("\n")}\n${out}`);
  }
});

test("values that touch in one word are all left out, in one row and over two", () => {
  const first = [() => `ghp_${made(36)}`, () => `xoxb-${made(36)}`, () => `AKIA${made(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ")}`, () => made(36)], seen = (out: string, value: string) => { for (let i = 0; i + 6 <= value.length; i++) if (out.includes(value.slice(i, i + 6))) return true; return false; };
  let hid = 0;
  for (const name of ["", "x ", "API_TOKEN=", 'API_TOKEN="', "TOKEN: ", "Bearer "]) for (const by of ["_", ".", "=", "/", "&", "+", ":", "|", "-", ","]) for (const one of first) for (const two of ["", ...first.map(f => by + f())]) {
    const rest = made(24), line = `${name}${one()}${by}${rest}${two}${name.endsWith('"') ? '"' : ""} done`;
    for (const cols of [line.length, line.length + 20, 40 + Math.floor(next() * 50)]) {
      const rows = drawn(line, cols); if (seen(shown(rows).join(""), rest)) continue;
      hid++; const out = shown(rows, cols); assert.ok(!seen(out.join(""), rest), `${cols} wide:\n${rows.join("\n")}\n${out.join("\n")}`);
    }
  }
  assert.ok(hid > 1_500, `${hid} compared`);
});

test("rows that only happen to fill the width lose nothing", () => {
  const same = (rows: string[], cols: number, why: string) => assert.deepEqual(shown(rows, cols), rows, why);
  const prose = "The deploy to staging took 12 minutes and 7 seconds, and version 2.4.1 of the kiln service answers on port 8080 again. ".repeat(6);
  const paths = "see /srv/shop/releases/current/packages/server/src/parcel-labels.test.ts and https://docs.example.com/deploys/staging/kiln?page=2 for more, or ann@example.com";
  for (let cols = 31; cols <= 99; cols++) { same(drawn(prose, cols), cols, `prose at ${cols}`); same(drawn(paths, cols), cols, `paths at ${cols}`); }
  const line = (a: string, b: string, c: string) => `| ${a.padEnd(18)} | ${b.padEnd(10)} | ${c.padEnd(6)} |`, table = [line("name", "state", "rows"), line("parcel_labels", "ready", "31"), line("kiln_shelves", "building", "77")];
  same(table, table[0]!.length, "a table as wide as the terminal");
  // A value inside one of them goes, and only that.
  const full = "key AKIAQ7ZK2M9XW4RT8LBP is in use"; assert.deepEqual(shown([full, "deploy done"], full.length), ["key <secret> is in use", "deploy done"]);
});

test("the edge: a wide character, a row that ends before it, and a width nobody knows", () => {
  const key = "AKIAQ7ZK2M9XW4RT8LBP", half = [`deploy key ${key.slice(0, 9)}`, `${key.slice(9)} done`], cols = half[0]!.length;
  assert.deepEqual(shown(half, cols), ["deploy key <secret>", "<secret> done"]);
  // Twice as wide as a letter: such a row fills the terminal with fewer characters.
  assert.deepEqual(shown([`\u7a96\u7a96 key ${key.slice(0, 9)}`, `${key.slice(9)} done`], 18), ["\u7a96\u7a96 key <secret>", "<secret> done"]);
  // It didn't fit in the last column, so it starts the next row.
  assert.deepEqual(shown(["API_TOKEN=k7Qz2mX9", "\u7a96pL4w done"], 19), ["API_TOKEN=<secret>", "<secret> done"]);
  // Spaces at a row's end are not in what Paseo hands over: what follows is another word.
  for (const wide of [cols + 1, cols + 5]) assert.deepEqual(shown(half, wide), half, "not full, not joined");
  assert.deepEqual(shown(half), half, "no width: each row by itself");
});

test("a terminal of full rows is checked in short turns, and ordinary text quickly", async () => {
  const cols = 80, chars = KEPT_LINES * cols;
  for (const text of ["The deploy took 12 minutes, and the kiln answers again. ", '{"a":1,"b":[2,3],"kiln":"shelf"},', "kiln.shelf-", "aGVsbG8gd29ybGQhIQ9x", `ghp_${made(36)} `, "eyJhbGciOi1-", "sk-ant-", "https://ann:kiln,", "\u7a96\u7a96 kiln "]) {
    // No space is taken off at a row's end, so all of it is one line.
    const long = text.repeat(Math.ceil(chars / text.length)).slice(0, chars), rows = Array.from({ length: KEPT_LINES }, (_, i) => long.slice(i * cols, i * cols + cols)).join("\n");
    let last = performance.now(), turn = 0, on = true; const tick = () => { const at = performance.now(); turn = Math.max(turn, at - last); last = at; if (on) setImmediate(tick); }; setImmediate(tick);
    const at = performance.now(), out = await withoutSecretsInTurns(rows, cols), ms = performance.now() - at; on = false; tick();
    if (process.env.SAY_MS) console.log(`${text.slice(0, 20)}: ${Math.round(ms)} ms, longest turn ${Math.round(turn)} ms`);
    // Far above what they take, for a busy machine: an idle one needs about a tenth of this.
    assert.ok(turn < 500, `${text}: a turn of ${Math.round(turn)} ms`); if (/^[T{]/.test(text)) assert.ok(ms < 3_000, `${text}: ${Math.round(ms)} ms`);
    if (/^(?:The|ghp)/.test(text)) assert.equal(out, withoutSecrets(rows, cols), "the same either way");
  }
});
