/**
 * What the Assistant is told when a tool got connected on the card while it sets up the sources (the-connect-card-ticks-itself):
 * Follow-up's own message, so the Assistant goes on, and never the developer's words. Every chat draws it as one quiet
 * line, "Linear connected, read 23 issues" (`connectedLine`). Pure.
 */
const PREFIX = "Follow-up setup: ";
/** The note's opening; the line it is drawn as ends with its first line. */
export const CONNECTED_NOTE = /^Follow-up setup: (.+ connected, .+)\nGo on with setup\.\s*$/;

/** `line`: what the test read said ("Read 23 issues"). */
export function connectedNote(name: string, line: string): string {
  const one = (s: string) => s.replace(/\s+/g, " ").trim();
  const said = one(line);
  return `${PREFIX}${one(name)} connected, ${said.charAt(0).toLowerCase()}${said.slice(1)}\nGo on with setup.`;
}
/** The quiet line for such a message, or null for any other. */
export const connectedLine = (text: string): string | null => CONNECTED_NOTE.exec(text.trim())?.[1] ?? null;
