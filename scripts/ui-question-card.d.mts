/** Types for scripts/ui-question-card.mjs, for tests that import it. Playwright's Page and Locator stay opaque here. */
type Page = any;
type Locator = any;
export function cardOption(page: Page, letter: string, label?: string): Locator;
export function cardSend(page: Page): Locator;
export function cardNote(page: Page): Locator;
export function waitCard(page: Page, options?: { timeout?: number }): Promise<void>;
export function answerCard(page: Page, letter: string, options?: { note?: string }): Promise<void>;
export function noteCard(page: Page, letter: string, note: string): Promise<Locator>;
export function questionRowName(id: string): RegExp;
export function questionRow(page: Page, id: string): Locator;
export function answerButton(page: Page, id: string): Locator;
export function openQuestion(page: Page, id: string, probe: Locator, options?: { timeout?: number }): Promise<void>;
