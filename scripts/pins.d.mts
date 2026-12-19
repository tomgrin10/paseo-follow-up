export type Pins = Record<string, any>;
export const PACKAGES: { paseo: "@getpaseo/cli"; claude: "@anthropic-ai/claude-code"; codex: "@openai/codex" };
export function readPins(file?: URL | string): Pins;
export function compare(a: string, b: string): number;
export function mcpMismatch(pins: Pins): string | null;
export function installedDrift(pins: Pins, run: (command: string, args: string[]) => Promise<string>): Promise<string[]>;
export function npmSpecs(pins: Pins, names?: string[]): string[];
