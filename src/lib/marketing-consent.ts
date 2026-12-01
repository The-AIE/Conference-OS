/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  MARKETING_CONSENT_KEY,
  MARKETING_CONSENT_RESET_KEY,
  parseMarketingConsent,
  type MarketingConsent,
} from "@/lib/marketing-consent-contract";
export { MARKETING_CONSENT_KEY, parseMarketingConsent, type MarketingConsent };

/**
 * Optional tracking requires an explicit choice in a first-party cookie.
 * The cookie contains only granted/denied, never a visitor identifier. It is
 * readable by the server on the very next request. Legacy localStorage grants
 * are not migrated: visitors must choose again. BroadcastChannel and storage
 * only notify other tabs; the cookie still governs first-party collection.
 */
export const MARKETING_CONSENT_EVENT = "marketing-consent-change";

let promptReopened = false;

export function readMarketingConsent(): MarketingConsent | null {
  if (typeof document === "undefined") return null;
  try {
    return parseMarketingConsent(document.cookie);
  } catch {
    // Fail closed when browser cookie access is blocked.
    return null;
  }
}

export function writeMarketingConsent(value: MarketingConsent): void {
  if (typeof window === "undefined") return;
  promptReopened = false;
  try {
    // The old generic cookie is ignored and left untouched. Secure + Path=/
    // without Domain lets browsers enforce the __Host- scope.
    if (value === "granted" && readMarketingConsent() !== "granted") {
      document.cookie = `${MARKETING_CONSENT_RESET_KEY}=1; Secure; Path=/; Max-Age=31536000; SameSite=Lax`;
      if (!document.cookie.split("; ").includes(`${MARKETING_CONSENT_RESET_KEY}=1`)) return;
    }
    document.cookie = `${MARKETING_CONSENT_KEY}=${value}; Secure; Path=/; Max-Age=31536000; SameSite=Lax`;
  } catch {
    // The banner re-checks persistence; an undecided visitor can still dismiss it with Decline.
  }
  try {
    openChannel();
    channel?.postMessage(value);
    if (listeners.size === 0) closeChannel();
  } catch {
    // Storage below also signals tabs when BroadcastChannel is unavailable.
  }
  try {
    const previous = Number(window.localStorage.getItem(MARKETING_CONSENT_KEY)?.split(":")[1]) || 0;
    window.localStorage.setItem(MARKETING_CONSENT_KEY, `${value}:${Math.max(Date.now(), previous + 1)}`);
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

const listeners = new Set<() => void>();
let channel: BroadcastChannel | undefined;
const notify = () => { for (const listener of listeners) listener(); };
function openChannel() {
  if (channel) return;
  try {
    channel = new BroadcastChannel(MARKETING_CONSENT_EVENT);
    channel.addEventListener("message", notify);
  } catch {
    // Storage events also notify; neither channel supplies consent itself.
  }
}
function closeChannel() { channel?.close(); channel = undefined; }
function resume() { openChannel(); notify(); }
export function subscribeMarketingConsent(onChange: () => void): () => void {
  listeners.add(onChange);
  if (listeners.size === 1) {
    openChannel();
    window.addEventListener(MARKETING_CONSENT_EVENT, notify);
    window.addEventListener("storage", notify);
    window.addEventListener("pagehide", closeChannel);
    window.addEventListener("pageshow", resume);
  }
  return () => {
    listeners.delete(onChange);
    if (listeners.size) return;
    closeChannel();
    window.removeEventListener(MARKETING_CONSENT_EVENT, notify);
    window.removeEventListener("storage", notify);
    window.removeEventListener("pagehide", closeChannel);
    window.removeEventListener("pageshow", resume);
  };
}

/** Operational portals do not load optional trackers or the consent overlay. */
export function isMarketingTrackingPath(pathname: string | null): boolean {
  return !!pathname && !/^\/(checkin|dashboard|speaker|sponsor|reviewer|promoter|reports|events\/[^/]+\/reviewer(?:-invite)?)(?:\/|$)/.test(pathname);
}
