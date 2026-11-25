/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Visitor consent for analytics and marketing trackers. Snippets load only
 * after "granted". "denied" and "no choice yet" load nothing.
 *
 * The choice lives in localStorage (this device only; it is never sent to
 * the server). When storage is blocked, the choice lasts for the current
 * page view, in memory.
 *
 * Known limit: declining after a tracker has already executed removes the
 * React nodes on the next render and reloads the document from the banner.
 * The reload is what drops a script the browser has already run. Unmounting
 * the node does not delete cookies that script already set.
 *
 * If localStorage rejects the new value, the write deletes the previous
 * entry so a reload cannot keep treating it as granted. When the delete
 * also fails and the old "granted" value is still readable, the choice does
 * not change and the banner must not reload (a reload would load trackers
 * again). A denial kept only in memory does not survive a later reload; the
 * next document starts undecided and loads no trackers.
 */

export const MARKETING_CONSENT_KEY = "marketing-consent";
export const MARKETING_CONSENT_EVENT = "marketing-consent-change";

export type MarketingConsent = "granted" | "denied";

let memoryChoice: MarketingConsent | null = null;
let promptReopened = false;

export function parseMarketingConsent(
  raw: string | null | undefined,
): MarketingConsent | null {
  return raw === "granted" || raw === "denied" ? raw : null;
}

export function readMarketingConsent(): MarketingConsent | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = parseMarketingConsent(
      window.localStorage.getItem(MARKETING_CONSENT_KEY),
    );
    if (stored) return stored;
  } catch {
    // Storage blocked: fall through to the in-memory choice.
  }
  return memoryChoice;
}

export function writeMarketingConsent(value: MarketingConsent): void {
  if (typeof window === "undefined") return;
  promptReopened = false;
  try {
    window.localStorage.setItem(MARKETING_CONSENT_KEY, value);
    memoryChoice = null;
  } catch {
    // Storage blocked the new value. Drop a previous grant when we can, so
    // a reload cannot keep it. If the delete also throws, a still-readable
    // stored value wins in readMarketingConsent.
    memoryChoice = value;
    try {
      window.localStorage.removeItem(MARKETING_CONSENT_KEY);
    } catch {
      // Both writes failed. memoryChoice applies only when getItem throws
      // or returns empty.
    }
  }
  window.dispatchEvent(new Event(MARKETING_CONSENT_EVENT));
}

/** Whether the visitor asked to change their choice (footer control). */
export function readMarketingPromptReopened(): boolean {
  return promptReopened;
}

/** Show the consent prompt again so the visitor can change their choice. */
export function reopenMarketingConsentPrompt(): void {
  if (typeof window === "undefined") return;
  promptReopened = true;
  window.dispatchEvent(new Event(MARKETING_CONSENT_EVENT));
}

export function subscribeMarketingConsent(onChange: () => void): () => void {
  window.addEventListener(MARKETING_CONSENT_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(MARKETING_CONSENT_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}
