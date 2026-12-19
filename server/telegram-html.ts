/**
 * Telegram's HTML (parse_mode "HTML") as the developer reads it (redaction-reads-what-the-developer-reads, invariant
 * 1063). A message is tags and text; the text carries entities (&lt; &gt; &amp; &quot; and numeric ones), which
 * Telegram shows as their characters. Redaction rules match that shown text, never the markup: a rule for ACME-\d+
 * catches "ACME-&#52;2" and "<b>ACME</b>-42", and what it puts back is escaped, so it shows as written.
 */

/** A tag Telegram's HTML could mean (anything else with a `<` is text Telegram refuses, kept as is). */
const TAG = /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/g;
/** A numeric entity is "&#" then an optional x and its digits (checked below: decimal only without the x). */
const ENTITY = /&(?:#([xX]?)([0-9a-fA-F]{1,7})|(lt|gt|amp|quot));/g;
const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: "\"" };

/** Entities to the characters Telegram shows. */
export function decodeEntities(text: string): string {
  return text.replace(ENTITY, (all, x: string | undefined, digits: string | undefined, name: string | undefined) => {
    if (name) return NAMED[name.toLowerCase()] ?? all;
    if (!x && !/^[0-9]+$/.test(digits!)) return all;
    const code = parseInt(digits!, x ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/** Text to Telegram HTML text. `quote` also escapes `"`, for an attribute's value. */
export function escapeHtml(text: string, quote = false): string {
  const t = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return quote ? t.replace(/"/g, "&quot;") : t;
}

/** What the developer reads: the tags gone, the entities decoded (the plain fallback when Telegram refuses the HTML). */
export function untag(html: string): string {
  return decodeEntities(html.replace(TAG, ""));
}

/** One rule's hit in the shown text: [start, end) and what replaces it. */
export type Hit = { start: number; end: number; replacement: string };
/** A rule over shown text: its hits, in order, not overlapping. Throws to fail closed. */
export type Find = (shown: string) => Hit[];

type Piece = { tag: true; raw: string } | { tag: false; raw: string; shown: string };

function pieces(html: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of html.matchAll(TAG)) {
    if (m.index! > at) { const raw = html.slice(at, m.index); out.push({ tag: false, raw, shown: decodeEntities(raw) }); }
    out.push({ tag: true, raw: m[0] });
    at = m.index! + m[0].length;
  }
  if (at < html.length) { const raw = html.slice(at); out.push({ tag: false, raw, shown: decodeEntities(raw) }); }
  return out;
}

/** Plain text with the hits applied. */
export function applyPlain(text: string, find: Find): string {
  let out = "", at = 0;
  for (const h of find(text)) { out += text.slice(at, h.start) + h.replacement; at = h.end; }
  return out + text.slice(at);
}

/**
 * Telegram HTML with one rule applied to what it shows. A hit that spans tags is replaced where it begins, and the
 * rest of its characters go; every tag stays, so the markup stays balanced. Text no hit touches keeps its exact
 * bytes. A tag's quoted attribute values (a link's address) are shown text too.
 */
export function applyHtml(html: string, find: Find): string {
  const parts = pieces(html);
  const shown = parts.map(p => p.tag ? "" : p.shown).join("");
  const hits = find(shown);
  if (!hits.length && !parts.some(p => p.tag && /=\s*["']/.test(p.raw))) return html;
  const gone = new Uint8Array(shown.length);
  const put = new Map<number, string>();
  for (const h of hits) { gone.fill(1, h.start, h.end); put.set(h.start, (put.get(h.start) ?? "") + h.replacement); }
  const lastText = parts.reduce((n, p, i) => p.tag ? n : i, -1);
  let pos = 0;
  const out = parts.map((p, i) => {
    if (p.tag) return attributes(p.raw, find);
    const a = pos, b = pos + p.shown.length;
    pos = b;
    const tail = i === lastText ? put.get(b) : undefined;
    let touched = tail !== undefined;
    for (let k = a; k < b && !touched; k++) touched = gone[k] === 1 || put.has(k);
    if (!touched) return p.raw;
    let text = "";
    for (let k = a; k < b; k++) {
      const r = put.get(k);
      if (r !== undefined) text += escapeHtml(r);
      if (!gone[k]) text += escapeHtml(p.shown[k - a]);
    }
    return text + (tail !== undefined ? escapeHtml(tail) : "");
  });
  // A hit with no text piece to hold it (a message of tags only).
  if (lastText === -1) for (const h of hits) out.push(escapeHtml(h.replacement));
  return out.join("");
}

function attributes(tag: string, find: Find): string {
  return tag.replace(/=\s*(["'])(.*?)\1/g, (all, q: string, value: string) => {
    const shown = decodeEntities(value);
    const next = applyPlain(shown, find);
    return next === shown ? all : `=${q}${escapeHtml(next, true).replace(/'/g, "&#39;")}${q}`;
  });
}

/**
 * A replacement string's `$` patterns for one match, as String.prototype.replace reads them ($$, $&, $`, $', $1..$99,
 * $<name>), so a rule means the same here as it did on the raw text.
 */
export function substitute(w: string, match: string, str: string, position: number, captures: readonly (string | undefined)[], named?: Record<string, string | undefined>): string {
  return w.replace(/\$(\$|&|`|'|(\d{1,2})|<([^>]*)>)/g, (all, x: string, d: string | undefined, name: string | undefined) => {
    if (x === "$") return "$";
    if (x === "&") return match;
    if (x === "`") return str.slice(0, position);
    if (x === "'") return str.slice(position + match.length);
    if (d !== undefined) {
      const n = Number(d);
      if (n >= 1 && n <= captures.length) return captures[n - 1] ?? "";
      if (d.length === 2) { const one = Number(d[0]); if (one >= 1 && one <= captures.length) return (captures[one - 1] ?? "") + d[1]; }
      return all;
    }
    return named ? named[name!] ?? "" : all;
  });
}
