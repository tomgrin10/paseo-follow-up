import { useSyncExternalStore } from "react";

/**
 * Setup's popup in this app session (setup-is-one-popup, client/setup-gate.tsx): which Follow-up surface draws it
 * (`owner`, the first to want it) and whether the done page is up (`done`: after Finish the server already says setup
 * is over). `closed` is a Close the host may not have yet. The host keeps Close (`view.closed`), so a put-away popup stays
 * away after a reload and on every device; nothing about it goes in the device's storage, which every host the app
 * shows shares (setup-close-is-one-hosts). This module is one host's copy.
 */
type Session = { owner: string | null; done: boolean; closed: boolean };
const FRESH: Session = { owner: null, done: false, closed: false };
let state: Session = FRESH;
const listeners = new Set<() => void>();
export const setupSession = {
  get: () => state,
  set(next: Partial<Session>) { state = { ...state, ...next }; listeners.forEach(l => l()); },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
};
export const useSetupSession = () => useSyncExternalStore(setupSession.subscribe, setupSession.get, setupSession.get);
/** Tests and a fresh app session: nobody draws the popup, no done page. */
export const resetSetupSession = () => setupSession.set(FRESH);

/** Close (X), before the host's answer comes back or when it never got it: put away for this session. */
export const setupClosed = (): boolean => state.closed;
export const closeSetup = () => setupSession.set({ closed: true });
/** Finish setup, Set up again, or setup ending: the next time setup is under way, the popup opens by itself. */
export const reopenSetup = () => { if (state.closed) setupSession.set({ closed: false }); };
