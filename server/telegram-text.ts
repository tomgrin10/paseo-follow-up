/**
 * What the Telegram bot says to whoever writes to it. Only the worker ever sends these, so they live here, beside
 * the bot, and never in `shared/text/` (every area there ships in the client bundle; the worker sent its earlier
 * bot replies as plain English the same way). The texts are fixed English, like the bot's errors in telegram.ts.
 */
const TRIES = 5, CODE_MINUTES = 10;
/** Telegram HTML: the developer's and an agent's words go as text, never as markup. */
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const ASK = "In Paseo, ask the Assistant";

export const botText = {
  /** How to pair, in telegram_act pair's and telegram_status's result (`pairing.say`); the Assistant passes it on word for word. */
  pairSteps: (bot: string, code: string) => `Tap this link on your phone, then tap Start. That's all: https://t.me/${bot}?start=${code}\nIf the link doesn't open, send the bot this code instead: ${code} (works for ${CODE_MINUTES} minutes).`,
  /** To someone not paired who wrote without a code (/start, or anything else), while pairing is possible. */
  askForCode: `Send me the code the Follow-up Assistant gave you. No code yet? ${ASK}: pair my Telegram.`,
  /** To a right pairing code. */
  paired: "Paired. Write or send a voice note here and it goes to your Assistant; its answers come back here.",
  /** After the paired answer, only while message reactions are on: what the bot's two reactions mean. */
  marks: "👀 means I have it, 👍 means the Assistant has it.",
  /** Last line of the paired answer: the /to command. */
  pairedTo: "/to sends to a workspace instead.",
  /** To a wrong pairing code; `left` is how many tries are left. */
  wrongCode: (left: number) => `That code doesn't match. Check it and send it again (${left} ${left === 1 ? "try" : "tries"} left), or ask the Assistant for a new one.`,
  /** Once a pairing code had its wrong tries. */
  usedUp: `That code doesn't match, and after ${TRIES} wrong tries it no longer works. ${ASK} for a new one: pair my Telegram.`,
  /** To the right pairing code after its 10 minutes. */
  expired: `That code has expired (codes work for ${CODE_MINUTES} minutes). ${ASK} for a new one: pair my Telegram.`,
  /** To something code-shaped when no pairing code is waiting. */
  unexpectedCode: `That isn't a code I'm expecting. ${ASK} for one: pair my Telegram.`,
  /** To someone already paired who sends /start or a pairing code again. */
  alreadyPaired: "Already connected. Just write or send a voice note.",
  /** A question asked on Telegram, answered by the agent it went to (a-request-ends-where-it-started). */
  relayAnswer: (name: string, answer: string) => `<b>${esc(name)}</b> answered:\n\n${esc(answer)}`,
  /** It answered in its own chat, and that answer couldn't be read. */
  relayInChat: (name: string) => `${esc(name)} answered in its own chat, and I couldn't read it from here. Open it in Paseo to see the answer.`,
  /** The question couldn't reach the agent. */
  relayFailed: (name: string, why: string) => `${esc(name)} couldn't take your question${why ? ` (${esc(why)})` : ""}. Ask again, or open it in Paseo.`,
  /** A decision the agent opened while handling the question: the question and its options, and where to answer it. */
  relayDecision: (name: string, q: { title: string; question: string; options: readonly { letter: string; label: string }[] }) =>
    [`<b>${esc(name)}</b> needs a decision: <b>${esc(q.title)}</b>`, esc(q.question), ...q.options.map(o => `${o.letter}. ${esc(o.label)}`), "Answer it in Paseo, in Needs you."].join("\n"),
  /** No answer yet after a while: once, never silence. */
  relayStatus: (name: string) => `Still with ${esc(name)}. Its answer comes here as soon as it replies.`,
} as const;
