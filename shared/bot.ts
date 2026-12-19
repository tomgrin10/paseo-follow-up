/**
 * A bot by GitHub's own type, or a login ending in `[bot]` (an app's account, or a read that didn't ask the type).
 * One rule for every reader: PR statistics and who counts as a reviewer (invariant 1067).
 */
export function isBotActor(actor: { __typename?: unknown; login?: unknown } | null | undefined): boolean {
  if (!actor) return false;
  return actor.__typename === "Bot" || (typeof actor.login === "string" && /\[bot\]$/i.test(actor.login));
}
