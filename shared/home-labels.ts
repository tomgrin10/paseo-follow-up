import type { HomeGroupId, Workstream } from "./home";
import type { Tr } from "./i18n";

/** Only fixed status headers. Project names are rendered separately and always kept verbatim. */
export function homeHeading(group: HomeGroupId, tr: Tr): string {
  switch (group) {
    case "needs": return tr("home.badgeLabels.needsYou");
    case "running": return tr("home.badgeLabels.working");
    case "updates": return tr("home.badgeLabels.updates");
    case "waiting": return tr("ui.liveHome.others");
    case "older": return tr("home.badgeLabels.older");
    case "later": return tr("home.badgeLabels.later");
    case "sending": return tr("home.badgeLabels.sending");
    case "quiet": return tr("home.badgeLabels.quiet");
  }
}

export function homeWord(word: string | null, tr: Tr): string | null {
  switch (word) {
    case "Permission": return tr("ui.liveHome.wordPermission");
    case "Error": return tr("ui.liveHome.wordError");
    case "Paused": return tr("ui.liveHome.wordPaused");
    case "Blocked": return tr("ui.liveHome.wordBlocked");
    case "Decision": return tr("ui.liveHome.wordDecision");
    case "Question": return tr("ui.liveHome.wordQuestion");
    case "Action": return tr("ui.liveHome.wordAction");
    case "Send": return tr("ui.liveHome.wordSend");
    case "Ready to finish": return tr("ui.liveHome.wordReadytofinish");
    case "Merge": return tr("ui.liveHome.wordMerge");
    case "Add reviewers": return tr("ui.liveHome.wordAddreviewers");
    case "Review": return tr("ui.liveHome.wordReview");
    case "Finished": return tr("ui.liveHome.wordFinished");
    case "Flagged": return tr("ui.liveHome.wordFlagged");
    case "PR closed": return tr("ui.liveHome.wordPRclosed");
    case "Merged": return tr("ui.liveHome.wordMerged");
    case "Urgent": return tr("ui.liveHome.wordUrgent");
    case "Reviewer": return tr("ui.liveHome.wordReviewer");
    case "Person": return tr("ui.liveHome.wordPerson");
    case "Asks you": return tr("ui.liveHome.wordAsksyou");
    case "Done": return tr("ui.liveHome.wordDone");
    default: return word;
  }
}

/** Translate a whole, generated state only. Never search-and-replace inside titles or replies. */
export function homeState(line: string, tr: Tr): string {
  if (line === "Waiting for the main agent to declare Done") return tr("ui.liveHome.waitingDone");
  if (line === "Paused at the usage limit") return tr("ui.liveHome.pausedLimit");
  if (line === "Working") return tr("home.badgeLabels.working");
  const match = /^(Working|Idle) (\d+[dhms](?: \d+[dhms])*)$/.exec(line);
  if (!match) return line;
  const duration = displayDuration(match[2], tr);
  return match[1] === "Working" ? tr("ui.liveHome.workingFor", { duration }) : tr("ui.liveHome.idleFor", { duration });
}

export function displayDuration(value: string, tr: Tr): string {
  if (value === "under a minute") return tr("ui.questions.underMinute");
  return value.replace(/(\d+)([dhms])/g, (_, n: string, unit: string) =>
    unit === "d" ? tr("ui.liveHome.day", { n }) : unit === "h" ? tr("ui.liveHome.hour", { n })
      : unit === "m" ? tr("ui.liveHome.minute", { n }) : tr("ui.liveHome.second", { n }));
}

export function homeDisplay(row: Workstream, tr: Tr): Workstream {
  const word = homeWord(row.word, tr);
  const line = row.group === "running" || row.group === "waiting" || (row.group === "quiet" && !row.readyToArchive)
    ? homeState(row.line, tr) : row.line;
  return word === row.word && line === row.line ? row : { ...row, word, line };
}
