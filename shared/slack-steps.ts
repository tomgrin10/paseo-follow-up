import type { SlackStatus } from "./channel";

/**
 * Whether setup's first step is behind the developer: a token Slack accepted proves the app exists. So someone who made
 * the app before (or by hand) pastes a token and the step ticks itself, with nothing to press first.
 */
export const slackAppMade = (tokens: Pick<SlackStatus["tokens"], "app" | "bot">): boolean => tokens.app !== "empty" || tokens.bot !== "empty";

/**
 * Follow-up's icon at the size Slack takes (a square of 512 to 2000 px; this is 1024 px). A manifest can't carry an
 * icon, so the developer uploads it. On GitHub, not in the package: docs/ isn't shipped.
 */
export const SLACK_ICON_URL = "https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/docs/slack-app-icon.png";
