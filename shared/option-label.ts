import { markdownText } from "./markdown";

/**
 * An option's label (or its consequence) as the words it shows, one line: the Markdown an agent writes read, its marks
 * dropped ("`30_000` ms" → "30_000 ms", "**Keep** it" → "Keep it"). The one way a surface that can't draw marks names
 * an option: what a screen reader hears, the Undo toast's words, the hover card of a cut chip, a heading built from the
 * label, and the width a chip line fits it to. Surfaces that draw it use `OptionLabel` (client/option-label.tsx),
 * which reads the same Markdown with RichText. Invariant 1029 (`option-labels-render-one-way`).
 */
export function optionWords(text: string | null | undefined): string {
  // Parsed whole first, as RichText parses it (a heading, paragraphs), then made one line: collapsing first would join
  // "**Keep\n\nexport**" into one bold run the renderer never draws.
  return markdownText(text ?? "").replace(/\s+/g, " ").trim();
}
