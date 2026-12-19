/** Types for scripts/view-ask.mjs, for tests that import it. */
type Page = any;
type Locator = any;
export const askCard: (page: Page) => Locator;
export const askReader: (page: Page) => Locator;
export const askStepName: (re: RegExp) => RegExp;
export const askStep: (page: Page, re: RegExp) => Locator;
export function askPlace(page: Page, o?: { timeout?: number }): Promise<"board" | "rows">;
export function openAsk(page: Page, title: string | RegExp, o?: { timeout?: number }): Promise<Locator>;
