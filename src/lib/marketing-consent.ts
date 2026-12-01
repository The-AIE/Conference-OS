/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  MARKETING_CONSENT_KEY,
  parseMarketingConsent,
  type MarketingConsent,
} from "@/lib/marketing-consent-contract";
export { MARKETING_CONSENT_KEY, parseMarketingConsent, type MarketingConsent };

/**
 * Optional tracking requires an explicit choice in a first-party cookie.
 * The cookie contains only granted/denied, never a visitor identifier. It is
 * readable by the server on the very next request. Legacy localStorage grants
 * are not migrated: visitors must choose again. BroadcastChannel and storage
 * only notify other tabs; blocked notifications cannot prevent withdrawal.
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
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    const choiceCookie = `${MARKETING_CONSENT_KEY}=${value}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
    document.cookie = choiceCookie;
    const copies = document.cookie.split(";").filter((part) => part.split("=", 1)[0].trim() === MARKETING_CONSENT_KEY).length;
    if (copies > 1 || readMarketingConsent() !== value) {
      // Cookie headers omit scope. Remove visible collisions at each possible
      // ancestor domain/path, then keep one host-only root preference.
      const { hostname, pathname } = window.location;
      const domains = ["", ...hostname.split(".").map((_, i, parts) => `; Domain=${parts.slice(i).join(".")}`)];
      const paths = new Set(["/", pathname]);
      for (let i = 1; i < pathname.length; i++) {
        if (pathname[i] === "/") {
          paths.add(pathname.slice(0, i));
          paths.add(pathname.slice(0, i + 1));
        }
      }
      for (const domain of domains) for (const path of paths) {
        document.cookie = `${MARKETING_CONSENT_KEY}=; Max-Age=0; Path=${path}${domain}${secure}`;
      }
      document.cookie = choiceCookie;
    }
  } catch {
    // The banner re-checks persistence; an undecided visitor can still dismiss it with Decline.
  }
  try {
    const channel = new BroadcastChannel(MARKETING_CONSENT_EVENT);
    channel.postMessage(value);
    channel.close();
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

export function subscribeMarketingConsent(onChange: () => void): () => void {
  let channel: BroadcastChannel | undefined;
  try {
    channel = new BroadcastChannel(MARKETING_CONSENT_EVENT);
    channel.addEventListener("message", onChange);
  } catch {
    // Storage events are the fallback; neither channel supplies consent itself.
  }
  window.addEventListener(MARKETING_CONSENT_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    channel?.close();
    window.removeEventListener(MARKETING_CONSENT_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}
