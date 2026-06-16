/**
 * "What's new" modal gating.
 *
 * We show a one-time welcome modal the first time a returning user loads a NEW
 * app version. The decision is a pure function of the last version this browser
 * saw vs. the version now running, so it's trivially unit-testable.
 */

export const WHATS_NEW_KEY = 'whatsNewSeenVersion';

/**
 * Whether to show the "Welcome to vX" modal.
 *
 * - First-ever load (no stored version) → NO: a brand-new user hasn't "updated",
 *   so we record the current version silently and stay quiet.
 * - Stored version differs from the running one → YES (they just updated).
 * - Same version → NO.
 */
export function shouldShowWhatsNew(lastSeen: string | null | undefined, current: string): boolean {
  if (!lastSeen) return false;
  return lastSeen !== current;
}
