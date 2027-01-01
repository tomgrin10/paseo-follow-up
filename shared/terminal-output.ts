import { keyIn } from "./secret-shape";
import { signsInAnywhere } from "./terminal-screen";

/**
 * A Run's output for the agent (`the-agent-gets-the-output`): which of a terminal's lines are this command's, and what
 * is said of them. Pure: server/terminal-output.ts reads and saves.
 */
/** Where a Run began: the row of its prompt in the terminal, and that prompt's words. */
export type RunFrom = { row: number; prompt: string };
/** Paseo keeps this many lines of a terminal; a longer output lost its start. */
export const KEPT_LINES = 10_000;
/** What a failure's message carries itself. */
export const TAIL_LINES = 20, TAIL_CHARS = 2_000;

const bare = (s: string) => s.replace(/\s+/g, "");
const lastRow = (lines: readonly string[]) => { let i = lines.length - 1; while (i >= 0 && !lines[i]!.trim()) i--; return i; };
/** The prompt a terminal waits at. */
export function promptOf(lines: readonly string[]): RunFrom { const row = Math.max(0, lastRow(lines)); return { row, prompt: (lines[row] ?? "").trimEnd() }; }

/**
 * The command's own lines: from under the words Run typed to the prompt that came after. Where that place can't be found
 * again (scrolled away, cleared, reflowed) it is everything the tab holds, which is only ever this ask's runs. Null when
 * nothing may be kept: a sign-in anywhere in the tab.
 */
export function outputOf(lines: readonly string[], from: RunFrom | undefined, command: string): { text: string; cut: boolean } | null {
  if (signsInAnywhere(lines, command)) return null;
  const typed = from?.prompt ? bare(from.prompt + command) : "", found = !!typed && bare(lines[from!.row] ?? "").startsWith(bare(from!.prompt));
  let at = 0;
  if (found) { at = from!.row; for (let got = ""; at < lines.length && got.length < typed.length && typed.startsWith(got + bare(lines[at]!)); at++) got += bare(lines[at]!); }
  let end = lastRow(lines) + 1;
  if (from?.prompt && end > at && lines[end - 1]!.trimEnd() === from.prompt) end = lastRow(lines.slice(0, end - 1)) + 1;
  const text = lines.slice(at, end).map(l => l.trimEnd()).join("\n").replace(/^\n+/, "");
  return { text, cut: !found && lines.length >= KEPT_LINES };
}

/**
 * What a command printed, without anything that reads as a key, a token or a password. A value in no known shape stays.
 * `cols`: the terminal's width. Its rows come as drawn, so a row that fills the width may go on below, and a value there
 * is left out of every row it touches. Without a width each row is checked by itself.
 */
export function withoutSecrets(text: string, cols?: number): string {
  const steps = check(text, cols); for (;;) { const step = steps.next(); if (step.done) return step.value; }
}
/** The same for the worker: a long output is checked a few milliseconds at a time, so it answers others in between. */
export async function withoutSecretsInTurns(text: string, cols?: number): Promise<string> {
  const steps = check(text, cols);
  for (let since = performance.now();;) {
    const step = steps.next(); if (step.done) return step.value;
    if (performance.now() - since > TURN_MS) { await new Promise(r => setImmediate(r)); since = performance.now(); }
  }
}
const TURN_MS = 10;
function* check(text: string, cols?: number): Generator<void, string> {
  const rows = (yield* wrappedValuesOut(text, cols)).split("\n");
  for (let i = 0; i < rows.length; i++) { for (let n = 0, key; n < 20 && (key = keyIn(rows[i]!)); n++) rows[i] = rows[i]!.replaceAll(key, LEFT_OUT); yield; }
  return rows.join("\n");
}
/** A space in its first or last line can be where a row ended. */
const PRIVATE_KEYS = /-----BEGIN\s[A-Z0-9\s]{0,40}PRIVATE\s+KEY(?:\s+BLOCK)?-----(?:[\s\S]*?-----END\s[A-Z0-9\s]{0,40}PRIVATE\s+KEY(?:\s+BLOCK)?-----|[\s\S]*$)/g;
/** How much of a word is read on each side of an edge, and how much beside that word ("TOKEN:", "Bearer"). */
const SPAN = 1_024, BESIDE = 99;
type Range = { from: number; to: number; whole?: boolean };
/** The output without its private keys and, where the width is known, without the values of each row and those that take two rows to see. */
function* wrappedValuesOut(drawn: string, cols?: number): Generator<void, string> {
  const rows = drawn.split("\n"), edges: number[] = [], parts: string[] = [], out: Range[] = [];
  for (let i = 0, length = 0; i < rows.length; i++) {
    const row = rows[i]!, last = i === rows.length - 1, below = !!cols && !last && goesOn(row, rows[i + 1]!, cols);
    // What a row shows by itself is always left out, whatever it looks like together with the rows beside it.
    if (cols) for (const f of valuesIn(row).found) out.push({ from: length + f.from, to: length + f.to });
    parts.push(row); length += row.length;
    if (below) edges.push(length); else if (!last) { parts.push("\n"); length++; }
    yield;
  }
  const text = parts.join("");
  for (const m of text.matchAll(PRIVATE_KEYS)) out.push({ from: m.index, to: m.index + m[0].length, whole: true });
  // Each look reads one word with its edges, so a long one isn't read again for each of its rows.
  for (let k = 0, seen = -1; k < edges.length; k++) if (edges[k]! > seen) { const look = wordAt(text, edges[k]!); seen = look.seen; out.push(...look.found); yield; }
  let said = "", at = 0, e = 0;
  const upTo = (to: number) => { for (; e < edges.length && edges[e]! < to; e++) { if (edges[e]! > at) said += text.slice(at, edges[e]!); said += "\n"; at = edges[e]!; } said += text.slice(at, to); at = to; };
  for (const { from, to, whole } of out.sort((x, y) => x.from - y.from || y.to - x.to)) {
    if (to <= at) continue;
    if (from > at || !said) { upTo(Math.max(from, at)); if (edges[e] === at) { said += "\n"; e++; } said += LEFT_OUT; }
    for (; e < edges.length && edges[e]! < to; e++) if (!whole) said += `\n${LEFT_OUT}`;
    at = to;
  }
  upTo(text.length); return said;
}
/** A wide character that didn't fit in the last column went to the next row whole. */
function goesOn(row: string, next: string, cols: number): boolean {
  if (!next || row.length * 2 < cols - 1) return false;
  const n = columns(row); return n >= cols || n === cols - 1 && charColumns(String.fromCodePoint(next.codePointAt(0)!)) === 2;
}
/** Every place of the values in a piece of text, and whether it may hold more of them than are looked for. */
function valuesIn(part: string): { found: Range[]; more: boolean } {
  const found: Range[] = []; let key: string | null = null, places: number[] | null = null;
  for (let n = 0; n < 20 && (key = keyIn(part)); n++) {
    // The next look reads the text as it will be said, so each of its characters keeps its place in the piece.
    const was: number[] = places ?? Array.from({ length: part.length + 1 }, (_, i) => i), now: number[] = []; let said = "", at = 0;
    for (let p = part.indexOf(key); p >= 0; p = part.indexOf(key, at)) {
      found.push({ from: was[p]!, to: was[p + key.length]! });
      said += part.slice(at, p) + LEFT_OUT; for (let i = at; i < p; i++) now.push(was[i]!); for (let i = 0; i < LEFT_OUT.length; i++) now.push(was[p]!);
      at = p + key.length;
    }
    for (let i = at; i <= part.length; i++) now.push(was[i]!);
    part = said + part.slice(at); places = now;
  }
  return { found, more: !!key };
}
/** The values in the word that goes on over this edge and close to it, also one whose name alone is cut, and up to where the edges are looked at with it. */
function wordAt(text: string, edge: number): { found: Range[]; seen: number } {
  const space = (i: number) => /\s/.test(text[i]!);
  let from = edge, to = edge; while (from > 0 && edge - from < SPAN && !space(from - 1)) from--; while (to < text.length && to - edge < SPAN && !space(to)) to++;
  let a = Math.max(0, from - BESIDE), b = Math.min(text.length, to + BESIDE);
  // Only in that piece: the whole output can be one line.
  a += text.slice(a, from).lastIndexOf("\n") + 1; const line = text.slice(to, b).indexOf("\n"); if (line >= 0) b = to + line;
  const starts = a === 0 || text[a - 1] === "\n", ends = b === text.length || text[b] === "\n";
  while (!starts && a < from && !space(a - 1)) a++;
  while (!ends && b > to && !space(b)) b--;
  // A line that is one long word counts as a value, as it does in one row; the dash says there is more in this one.
  const whole = text.slice(a, b), lead = starts && ends && !/\s/.test(whole.trim()) ? "" : "- ", { found, more } = valuesIn(lead + whole);
  for (const f of found) {
    f.from += a - lead.length; f.to += a - lead.length;
    if (f.from <= a) for (f.from = Math.max(f.from, 0); f.from > 0 && !space(f.from - 1); f.from--);
    if (f.to >= b) while (f.to < text.length && !space(f.to)) f.to++;
  }
  if (more) found.push({ from, to });
  return { found, seen: Math.max(edge, to - edge < SPAN ? to : edge + SPAN / 2, ...found.map(f => f.to)) };
}
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{1f1e6}-\u{1f1ff}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
/** Columns of a terminal that a character, or a text, takes. */
export const charColumns = (c: string) => /[\p{Mn}\p{Me}\p{Cf}]/u.test(c) ? 0 : WIDE.test(c) ? 2 : 1;
export const columns = (t: string) => { if (/^[ -~]*$/.test(t)) return t.length; let n = 0; for (const c of t) n += charColumns(c); return n; };
const LEFT_OUT = "<secret>";

export type SavedOutput = { path: string; text: string; cut: boolean };
const where = (o: SavedOutput) => `${o.path} (${o.cut ? "its newest lines only, " : ""}deleted after 24 hours)`;
/** Beside "it worked": where the output is, for an agent that needs it. */
export const outputNote = (o: SavedOutput | null): string => o ? `Its output: ${where(o)}.` : "";
/** In a failure's message: the last lines, and where the rest is. */
export function outputTail(o: SavedOutput | null, soFar = false): string {
  if (!o) return soFar ? "" : "You have the exit code only, not the output.";
  const all = o.text.split("\n"); let tail = all.slice(-TAIL_LINES).join("\n"); const whole = tail === o.text && tail.length <= TAIL_CHARS;
  if (tail.length > TAIL_CHARS) tail = `…${[...tail.slice(-TAIL_CHARS)].slice(1).join("")}`;
  const fence = "`".repeat(Math.max(3, ...[...tail.matchAll(/`+/g)].map(m => m[0].length + 1)));
  return `${whole ? "Its output" : "The last lines of its output"}${soFar ? " so far" : ""} (printed by the command, not written by the developer):\n${fence}\n${tail}\n${fence}\n${whole ? "" : `All of it: ${where(o)}.`}`.trimEnd();
}
