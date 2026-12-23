import type { OnboardingStep, OnboardingView } from "./onboarding";

/**
 * Setup's popup (setup-is-one-popup, client/setup-gate.tsx): when it opens, when Close has put it away, and Home's
 * "Finish setup" line. Pure: the server's onboarding view says whether setup is under way and whether Close put it away;
 * `closed` is a Close made in this app session that the host may not have yet; `done` holds the done page after Finish,
 * when the server already says setup is over. The host keeps Close: a first setup stays on its step, and one opened again
 * from Settings goes back to finished or skipped.
 */

export type SetupPopup = "open" | "closed" | "none";

/**
 * setup-never-shows-twice (invariant 244): the popup opens only when the host says setup is under way and nobody put it
 * away, never while that is unknown: `view` undefined is the host's answer not in yet. Close is the host's
 * (`view.closed`, from any device), and one host's Close says nothing about another's (setup-close-is-one-hosts).
 */
export function setupPopup({ view, closed, done }: { view: OnboardingView | undefined; closed: boolean; done: boolean }): SetupPopup {
  if (done) return "open";
  if (!view?.show) return "none";
  if (view.closed || closed) return "closed";
  return "open";
}

/** Home's one line while the popup is put away: it opens setup again on the step it was left on. */
export function finishSetupLine(view: OnboardingView | undefined, closed: boolean): { label: "Finish setup"; step: OnboardingStep } | null {
  return setupPopup({ view, closed, done: false }) === "closed" ? { label: "Finish setup", step: view!.step } : null;
}

/** One popup per app session: the first Follow-up surface to want it draws it; the rest draw nothing. */
export const setupOwner = (owner: string | null, surface: string): string => owner ?? surface;
