/**
 * The updater's stored reason (updates.jsonl) as a public report may carry it. It can quote Paseo or npm, so it can name
 * a path, a registry, a machine or a credential, and the report's own redaction knows only this machine's. The words up
 * to the first that could be one of those are kept, and the rest is dropped: what went wrong comes first in an error,
 * where it went wrong after it.
 */
const MAX = 160;
/** The next word is a host ("ENOTFOUND dev-box") or a credential ("token: abc"). */
const NAMES_NEXT = /^(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|lookup|host|hostname|bearer|basic|token|password|passwd|secret|key)$/i;
const unsafe = (word: string) => {
  const w = word.replace(/^[("'`[<]+|[)"'`\]>,;:.!?]+$/g, "");
  return /[\\/@=~]/.test(w)                                    // a path, a URL, an address, key=value
    || /:\S*:|:\d+$/.test(w)                                   // an IPv6 address, host:port
    || /^\d{1,3}(?:\.\d{1,3}){3}/.test(w)                      // an IPv4 address
    || /\.[a-z][a-z-]*$/i.test(w)                              // a host's or a file's name; a version ends in a number
    || /[A-Za-z0-9_-]{24,}/.test(w);                           // a long id or a token
};

export function reasonForReport(reason: string | null | undefined): string | null {
  const words = (reason ?? "").trim().split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  for (const word of words) {
    if (unsafe(word) || NAMES_NEXT.test((kept.at(-1) ?? "").replace(/\W+$/, ""))) break;
    kept.push(word);
  }
  if (!kept.length) return null;
  const text = kept.join(" ");
  if (text.length > MAX) return `${text.slice(0, MAX).trimEnd()}…`;
  return kept.length < words.length ? `${text} …` : text;
}
