// #683: a reply whose fenced block another plugin may draw as a card (charts, forms). Follow-up draws every fence as a
// code box; a fence in a language it knows as code is meant that way. Any other language is one Follow-up has no
// meaning for, so Paseo's chat (where installed plugins' timeline transformers run) may draw it differently. This
// file never names another plugin's fence format: it only knows what reads as code.
import { parseMarkdown, type MdBlock } from "./markdown";

/** Fence languages Follow-up draws as code and means as code: programming, data, shell, markup and diff. */
export const CODE_LANGS: ReadonlySet<string> = new Set([
  "", "text", "txt", "plain", "plaintext", "console", "log", "output", "terminal",
  "sh", "bash", "zsh", "fish", "shell", "shellsession", "ps", "ps1", "powershell", "bat", "cmd", "nu",
  "js", "jsx", "mjs", "cjs", "javascript", "ts", "tsx", "mts", "cts", "typescript", "json", "jsonc", "json5", "jsonl", "ndjson",
  "py", "python", "ipython", "rb", "ruby", "go", "golang", "rs", "rust", "java", "kt", "kotlin", "kts", "scala", "groovy", "gradle",
  "c", "h", "cpp", "c++", "cc", "cxx", "hpp", "cs", "csharp", "c#", "fs", "fsharp", "f#", "swift", "objc", "objective-c", "m", "mm",
  "php", "pl", "perl", "lua", "r", "jl", "julia", "dart", "elixir", "ex", "exs", "erl", "erlang", "hs", "haskell", "ml", "ocaml",
  "clj", "clojure", "lisp", "scheme", "el", "elisp", "zig", "nim", "v", "vb", "vbnet", "asm", "nasm", "wasm", "wat", "sol", "solidity",
  "sql", "psql", "pgsql", "mysql", "sqlite", "plsql", "graphql", "gql", "prisma", "proto", "protobuf", "thrift",
  "html", "htm", "xml", "svg", "xhtml", "vue", "svelte", "astro", "css", "scss", "sass", "less", "styl", "stylus",
  "md", "markdown", "mdx", "rst", "tex", "latex", "adoc", "asciidoc",
  "yaml", "yml", "toml", "ini", "cfg", "conf", "env", "dotenv", "properties", "csv", "tsv",
  "dockerfile", "docker", "containerfile", "makefile", "make", "cmake", "nix", "hcl", "tf", "terraform", "bicep", "nginx", "apache",
  "diff", "patch", "git", "gitignore", "regex", "http", "curl", "jq", "awk", "sed", "vim", "viml", "applescript",
]);

/** The fenced blocks' languages in a Markdown text, lowercased ("" for a bare fence). */
export const fenceLangs = (text: string): string[] =>
  text.includes("```") || text.includes("~~~") ? langsIn(parseMarkdown(text)) : [];
/** Code blocks at any depth: a fence inside `<details>` or a quote is drawn as a card by Paseo's chat too. */
const langsIn = (blocks: readonly MdBlock[]): string[] =>
  blocks.flatMap(b => b.kind === "code" ? [b.lang.toLowerCase()] : b.kind === "details" || b.kind === "quote" ? langsIn(b.blocks) : []);

/** A fenced block in a language Follow-up has no meaning for (generic: no plugin's format is named). */
export const hasForeignFence = (text: string): boolean => fenceLangs(text).some(lang => !CODE_LANGS.has(lang));

/** Whether any of the agent's replies in a read carries such a block: a cut reply by its uncut classification (`foreign`, false included), else by its text. */
export const turnHasForeignFence = (turn: { rows: readonly { kind: string; text?: string; foreign?: boolean }[]; empty?: boolean; older?: boolean } | null | undefined): boolean =>
  !!turn && turn.rows.some(r => r.kind === "reply" && (r.foreign ?? hasForeignFence(r.text ?? "")));

/**
 * Who draws the full Chat section's body (never the peek, which stays text):
 * - `ours`: Follow-up's own body (`a-chat-section-keeps-what-it-read`), the default.
 * - `paseo`: Paseo's `<AgentChat>`, only when the host has it and a read reply carries a foreign fence. Measured on
 *   Paseo 0.21.5 (docs/client.md#chat-section): it opens slower and shows hook feedback. This turns back to `ours` in
 *   the same change that draws such a reply in Follow-up's body through Paseo's one-message component, once Paseo ships
 *   one (asked for upstream; its name isn't settled), never on the export alone: until the body uses it, `ours` would
 *   show the card's source again.
 */
export function chatBodyDrawer(input: { hostAgentChat: boolean; foreignFence: boolean }): "ours" | "paseo" {
  return input.hostAgentChat && input.foreignFence ? "paseo" : "ours";
}
