1029. **Option labels render one way everywhere** (`option-labels-render-one-way`). A question's option label (and
   its consequence) is drawn on every surface through `OptionLabel` (`client/option-label.tsx`, RichText, so the
   agent's Markdown shows as code and bold, never as backticks or asterisks): Home's answer chips, and the shared
   `OptionRow` that Needs you, the side panel, the workspace view, Catch up and the brief's decisions draw. Where marks
   can't be drawn (a spoken name, the Undo toast, a cut chip's hover card, a heading built from the label, the width a
   chip line fits) it is put in words through `optionWords` (`shared/option-label.ts`), the same Markdown with its
   marks dropped. 2026-12-17, the steps-md render scene: Home's chips drew "`30_000` ms | `60_000` ms" raw
   (`<Text>{chip.label}</Text>` since the chips came in, 04e83e7f7) while the question card drew the same labels as
   code; the agent-text scan of invariant 187 listed `o.label` but not `chip.label`. Guarded by
   `tests/option-labels.test.ts` (spoken names, the fitted width and the note heading read the words; `ChipLine` and
   `OptionRow` rendered with Markdown labels draw no raw mark; a scan fails when any client file draws an option label
   in `<Text>` or `<RichText>`, or puts it in words, outside `OptionLabel` and `optionWords`).
