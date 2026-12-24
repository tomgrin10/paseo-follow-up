/**
 * a-full-conversation-is-compacted-never-retried. A provider refuses every prompt once the conversation is longer than
 * its model can read, so a retry can only fail the same way; a compaction is what frees it. These are the providers' own
 * words for it. A usage limit, a rate limit, and a limit on what one reply may write are other errors.
 */
const FULL: readonly RegExp[] = [
  /\bprompt(?: is|_is)?[ _]too[ _]long\b/i, // Claude ("Prompt is too long", "prompt_too_long"), GitHub Copilot's API
  /\binput is too long(?: for requested model)?\b/i, // Claude on Bedrock
  /\bcontext_length_exceeded\b/i, // OpenAI's code, OpenCode and Pi pass it on
  /\bcontext_?window_?exceeded\b/i, // Codex's codexErrorInfo
  /\bran out of room in the model'?s context window\b/i, // Codex
  /\b(?:input|prompt|request|conversation|messages?)\b[^.\n]{0,60}\bexceeds? (?:the |your )?(?:model'?s )?(?:maximum )?context (?:window|length|limit)\b/i, // OpenAI
  /\bmaximum context length is [\d,]+ tokens\b/i, // OpenAI chat completions, vLLM, OpenRouter
  /\binput token count\b[^.\n]{0,40}\bexceeds the maximum number of tokens\b/i, // Gemini
  /\binput length and `?max_tokens`? exceed context limit\b/i, // Anthropic's API
];
export const conversationFull = (message: unknown, code?: unknown): boolean =>
  typeof message === "string" && FULL.some(r => r.test(message.replace(/\s+/g, " "))) || typeof code === "string" && FULL.some(r => r.test(code));

/** A prompt stopped because another took its place is reported on the turn that goes on: that turn refused nothing. */
export const refusesNothing = (message: string): boolean => /the turn was stopped before its prompt was checked/i.test(message);

/** The same failure again: its words without the parts that change every time (request ids, counts, times). */
const plain = (m: string) => m.toLowerCase().replace(/[0-9a-f]{8,}|\breq_\w+|\d+/g, "#").replace(/\s+/g, " ").trim();
export const sameError = (a: string | null | undefined, b: string | null | undefined): boolean => !!a && !!b && plain(a) === plain(b);
