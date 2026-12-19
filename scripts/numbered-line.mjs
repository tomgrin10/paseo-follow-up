// How a screenshot scene matches a numbered line ("2. Where should the export land?") on screen.
//
// Follow-up draws agent text and a card's numbered questions through RichText, which reads "N. words" as a Markdown
// list item: the number is drawn in its own column, a node apart from the words (client/rich-text.tsx, the "list"
// block). The row's text is then "2.Where should…", with no space, so `page.getByText("2. Where should…")` never
// matches and the shot times out (2026-12-18, question-links ql-timeline: "3. Should archived workspaces stay…").
// Scenes match such a line with `numberedLine(n, words)`; tests/screenshot-scenes.test.ts fails on a text matcher
// that spells the number and the words as one string.

/** A literal text matcher that starts with a list number ("3. Words", "3) Words"), which never matches a drawn line. */
export const NUMBERED_LITERAL = /^\s*\d+[.)]\s+\S/;

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The text of numbered line `n` whose words are `words`, as the page draws it: the number and the words as separate
 * nodes (any or no space between them). Matches the line's own row, not a card around it.
 */
export const numberedLine = (n, words) => new RegExp(`^\\s*${n}[.)]\\s*${escape(words.trim())}\\s*$`);
