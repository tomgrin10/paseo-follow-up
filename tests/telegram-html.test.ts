import test from "node:test";
import assert from "node:assert/strict";
import { applyHtml, applyPlain, decodeEntities, escapeHtml, substitute, untag, type Find } from "../server/telegram-html";

// redaction-reads-what-the-developer-reads (invariant 1063): Telegram HTML as the developer reads it. Strings invented.

const literal = (word: string, replacement: string): Find => shown => {
  const hits = [];
  for (let at = shown.indexOf(word); at !== -1; at = shown.indexOf(word, at + Math.max(1, word.length))) hits.push({ start: at, end: at + word.length, replacement });
  return hits;
};

test("telegram html: entities decode as Telegram shows them; untag is the plain fallback", () => {
  assert.equal(decodeEntities("A&#45;1 &#x41; &lt;b&gt; &amp;amp; &quot;q&quot; &nbsp; &#0;"), "A-1 A <b> &amp; \"q\" &nbsp; &#0;", "only Telegram's entities; an unknown or a zero one stays");
  assert.equal(untag("<b>ACME</b>-&#52;2 <a href=\"https://example.com\">link</a>"), "ACME-42 link");
  assert.equal(escapeHtml("a<b>&\"c\"", true), "a&lt;b&gt;&amp;&quot;c&quot;");
});

test("telegram html: a hit keeps every tag; untouched text keeps its bytes; a hit at the end or in a tag-only message lands", () => {
  assert.equal(applyHtml("<b>one</b> &#116;wo <i>three</i>", literal("two", "2")), "<b>one</b> 2 <i>three</i>");
  assert.equal(applyHtml("x &#116;wo", literal("nothing", "-")), "x &#116;wo", "no hit: the same bytes");
  assert.equal(applyHtml("<b>a</b>", shown => [{ start: shown.length, end: shown.length, replacement: "!" }]), "<b>a!</b>");
  assert.equal(applyHtml("<b></b>", () => [{ start: 0, end: 0, replacement: "<x>" }]), "<b></b>&lt;x&gt;");
  assert.equal(applyPlain("a R&D b", literal("R&D", "[team]")), "a [team] b");
});

test("telegram html: a replacement's $ patterns read as String.prototype.replace reads them", () => {
  const cases: [string, RegExp, string][] = [["BETA-7 and BETA-8", /BETA-(\d+)/g, "[$1]"], ["ab", /(?<x>a)/g, "<$<x>>"], ["ab", /a/g, "$$&$'$`"], ["ab", /(a)/g, "$10"], ["ab", /a/g, "$2"]];
  for (const [text, re, w] of cases) {
    let out = "", at = 0;
    for (const m of text.matchAll(re)) { out += text.slice(at, m.index) + substitute(w, m[0], text, m.index!, m.slice(1), m.groups); at = m.index! + m[0].length; }
    assert.equal(out + text.slice(at), text.replace(re, w), `${re} ${w}`);
  }
});
