/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Optional tracking requires an explicit choice in a first-party cookie.
 * The cookie contains only granted/denied, never a visitor identifier. It is
 * readable by the server on the very next request. Legacy localStorage grants
 * are not migrated: visitors must choose again. localStorage only notifies
 * other tabs; a blocked localStorage write cannot prevent withdrawal.
 */
export const MARKETING_CONSENT_KEY = "marketing-consent";
export const MARKETING_CONSENT_EVENT = "marketing-consent-change";

export type MarketingConsent = "granted" | "denied";

let promptReopened = false;

export function parseMarketingConsent(
  raw: string | null | undefined,
): MarketingConsent | null {
  return raw === "granted" || raw === "denied" ? raw : null;
}

export function readMarketingConsent(): MarketingConsent | null {
  if (typeof document === "undefined") return null;
  try {
    const entry = document.cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${MARKETING_CONSENT_KEY}=`));
    return parseMarketingConsent(
      entry?.slice(MARKETING_CONSENT_KEY.length + 1),
    );
  } catch {
    // Fail closed when browser cookie access is blocked.
    return null;
  }
}

export function writeMarketingConsent(value: MarketingConsent): void {
  if (typeof window === "undefined") return;
  promptReopened = false;
  try {
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${MARKETING_CONSENT_KEY}=${value}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  } catch {
    // The banner checks the persisted choice and stays open if it failed.
  }
  try {
    window.localStorage.setItem(MARKETING_CONSENT_KEY, value);
  } catch {
    // Drop a stale notification value when possible. The cookie is authoritative.
    try {
      window.localStorage.removeItem(MARKETING_CONSENT_KEY);
    } catch {
      // Blocked localStorage cannot prevent a cookie-based withdrawal.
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
