/**
 * Does some text clearly hold a key? (a-reply-never-carries-a-secret, docs/needs-you.md#reply-to-anything). A Reply on a
 * row with a secret field goes to the agent's chat, so a key pasted there by mistake is refused before it leaves. Only
 * shapes that are nothing else count: a known prefix with a key's length, a private key block, a JWT, or the asked
 * name set to a long value. A commit hash, a UUID, a URL or a path is an ordinary reply and goes through.
 *
 * Returns the key itself (what "Put it in the field" moves), or null. Never log or quote what it returns.
 */
const KEYS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----)?/,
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
];

export function keyIn(text: string, name?: string | null): string | null {
  for (const k of KEYS) { const m = k.exec(text); if (m) return m[0]; }
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return null;
  // NAME=value, with a value no variable, path or sentence looks like: one long run of letters and digits.
  const m = new RegExp(`\\b${name}\\s*=\\s*["']?((?=[A-Za-z_+=-]*\\d)[A-Za-z0-9_+=-]{16,})(?=["']?(?:\\s|$))`).exec(text);
  return m ? m[1]! : null;
}
