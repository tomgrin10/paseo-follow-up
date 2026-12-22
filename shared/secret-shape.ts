/**
 * Does some text hold the secret itself? (a-reply-never-carries-a-secret, docs/needs-you.md#reply-to-anything). Asked
 * only about a Reply on a row with a secret field: it goes to the agent's chat, and pasting just the key there is the
 * likeliest mistake. So it is strict: a known key shape, a private key, a Bearer token, a URL with a password, a value
 * given to a secret's name, a random-looking run of characters, or a reply that is nothing but one long unbroken token.
 * A 40-character commit hash, an image digest, a UUID, an email address, a plain URL, a path, a variable and ordinary words go through.
 *
 * Returns the value itself (what "Put it in the field" moves; the whole reply when that is all it is), or null. Never log
 * or quote what it returns.
 */
/** A PEM or PGP private key; one whose END line is missing runs to the end of the text. */
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|[\s\S]*$)/;
const KEYS: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bsk-(?:ant|proj|svcacct|admin)-(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{20,}/,
  /\bsk-(?=[A-Za-z]*\d)[A-Za-z0-9]{32,}/,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\bwhsec_[A-Za-z0-9+/=]{24,}/,
  /\bxox[abeoprs]-(?=[A-Za-z-]*\d)[A-Za-z0-9-]{20,}/,
  /\bxapp-\d-[A-Za-z0-9-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\blin_(?:api|oauth)_[A-Za-z0-9]{30,}/,
  /\bnpm_[A-Za-z0-9]{36}\b/,
  /\bhf_[A-Za-z0-9]{30,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}/,
  // A URL that carries its own password ("host:8080/path@v2" is a port and a path, not one).
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:(?!\d+(?:[/?#]|$))[^\s@]+@[^\s"'`]+/i,
];

const HASH_OR_UUID = /\b(?:sha256:[0-9a-f]{64}|[0-9a-f]{40}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/gi;
/** An email address, a service account's too, unless its name is random characters. */
const isEmail = (s: string) => { const name = /^([\w.+-]+)@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.exec(s)?.[1]; return !!name && !name.split(/[-_.+]/).some(p => p.length >= 16 && random(p)); };
const URL_ALONE = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;
const unquote = (s: string) => /^(["'`])([\s\S]*)\1[,;]?$/.exec(s)?.[2]?.trim() ?? s;
/** How long its runs of one kind are ("UserCard2" is User, Card, 2): words run long, random characters switch kind every one or two. */
const runLength = (s: string) => { const runs = s.match(/[A-Z]?[a-z]+|[A-Z]+|\d+/g) ?? []; return runs.length ? runs.join("").length / runs.length : 0; };
/** Letters and digits, or both cases, that switch as fast as only random characters do. */
const random = (s: string) => /^(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{32,}$/i.test(s) || (/\d/.test(s) && /[a-z]/i.test(s) || /[a-z]/.test(s) && /[A-Z]/.test(s)) && runLength(s) < (s.length >= 32 && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s) ? 3.4 : 2.6);
/** A path: rooted with a folder that is a word, or folders that all read as words. */
const isPath = (s: string) => {
  const parts = s.split("/").filter(Boolean);
  if (/^(?:~|\.{1,2})?\//.test(s)) return parts.some(p => /^[a-z][a-z._-]{2,}$/.test(p));
  return parts.length > 1 && parts.every(p => !random(p));
};
/** A variable, a placeholder, a word for nothing: not a value. */
const NO_VALUE = /^(?:\$|%\w+%$|<|\{|\.{3}|\u2026|\*+$|x+$|(?:true|false|null|none|empty|missing|unset|undefined|expired|invalid)[.,;!?]?$)/i;
const plain = (s: string) => NO_VALUE.test(s) || isEmail(s) || isPath(s) || URL_ALONE.test(s) || (rest => rest !== s && !random(rest))(s.replace(HASH_OR_UUID, ""));

/** The value a secret's name is given: `NAME=value`, `NAME: value`. The asked name, or any NAME that says it is one. */
function named(text: string, name?: string | null): string | null {
  const asked = name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? `${name}|` : "";
  const each = new RegExp(`(?<![A-Za-z0-9_$])(?:${asked}[A-Z][A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|PWD|CREDENTIALS?))["']?\\s*(=|:)[ \\t]*(?:"([^"\\n]+)"|'([^'\\n]+)'|(\\S+)([^\\n]*))`, "g");
  for (const m of text.matchAll(each)) {
    const quoted = m[2] ?? m[3];
    const value = quoted ?? m[4]!.replace(/[.,;!?)]+$/, "");
    if (value.length < 4 || plain(value)) continue;
    // After a colon people also write a sentence ("ACME_TOKEN: why do you need it?"): one word counts only when it can't be one.
    if (m[1] === ":" && quoted === undefined && !(random(value) || (!m[5]!.trim() && (/\d/.test(value) || value.length >= 16)))) continue;
    return value;
  }
  return null;
}

export function keyIn(text: string, name?: string | null): string | null {
  const whole = unquote(text.trim());
  // A key file pasted whole (a service account's JSON) moves whole.
  const pem = PRIVATE_KEY.exec(text)?.[0].trimEnd();
  if (pem) return /^\{[\s\S]*\}$/.test(whole) ? whole : pem;
  // Nothing but the value: all of it moves, whatever part of it a shape below knows.
  const one = !/\s/.test(whole);
  for (const k of KEYS) { const m = k.exec(text); if (m) return one && !named(text, name) ? whole : m[0]; }
  const value = named(text, name);
  if (value) return value;
  const bearer = /\bbearer\s+["']?([A-Za-z0-9._~+/=-]{8,})/i.exec(text)?.[1];
  if (bearer && (/\d/.test(bearer) || bearer.length >= 20) && !plain(bearer)) return bearer;
  // Long lines of nothing but base64: a key body without its header.
  if (/^(?:[A-Za-z0-9+/=]{32,}\r?\n)+[A-Za-z0-9+/=]+$/.test(whole)) return whole;
  if (one && whole.length >= 16 && !plain(whole) && !plain(whole.replace(/^[A-Za-z_]\w*=(?=[^=])/, "")) && !(/^[A-Z][A-Z0-9_]*$/.test(whole) && whole.includes("_") && !random(whole))) return whole;
  // Among words: a run no word, path, URL or hash looks like.
  for (const m of text.replace(HASH_OR_UUID, h => " ".repeat(h.length)).matchAll(/[^\s"'`()<>[\]{},;]+/g)) {
    const run = m[0].replace(/[.:!?]+$/, "");
    if (run.length >= 20 && !plain(run) && [...run.split(/[-_.:@#=]/).filter(p => p.length >= 16), ...run.length >= 32 && /^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])[\w+/=-]+$/.test(run) ? [run] : []].some(random)) return run;
  }
  return null;
}
