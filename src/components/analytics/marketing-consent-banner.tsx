/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  useHydrated,
  useMarketingConsent,
  useMarketingPromptReopened,
} from "@/lib/hooks/use-marketing-consent";
import {
  isMarketingTrackingPath,
  readMarketingConsent,
  reopenMarketingConsentPrompt,
  writeMarketingConsent,
  type MarketingConsent,
} from "@/lib/marketing-consent";

function choose(value: MarketingConsent): boolean {
  const previous = readMarketingConsent();
  writeMarketingConsent(value);
  const now = readMarketingConsent();
  if (value === "denied" && previous === null && now === null) return true;
  // Storage kept the previous value. Leave the prompt open on that value
  // instead of reloading back into the trackers.
  if (now !== value) {
    reopenMarketingConsentPrompt();
    return false;
  }
  return false;
}

/**
 * Asks once whether optional analytics and marketing cookies may run, and
 * again when the visitor opens "Cookie preferences". Fixed-position, so it
 * does not shift the page. Public pages include it with the first-party tracker;
 * it renders only after hydration.
 */
export function MarketingConsentBanner() {
  // A blocked cookie must not trap an undecided visitor behind the prompt.
  // This dismisses only the UI; the tracker and server still require the cookie.
  const [dismissedWithoutCookie, setDismissedWithoutCookie] = useState(false);
  const hydrated = useHydrated();
  const consent = useMarketingConsent();
  const reopened = useMarketingPromptReopened();
  const pathname = usePathname();
  const previous = useRef(consent);
  useEffect(() => {
    // Includes notifications from other tabs: removing a node cannot stop a running tag.
    if (previous.current === "granted" && consent === "denied") window.location.reload();
    previous.current = consent;
  }, [consent]);
  if (!isMarketingTrackingPath(pathname)) return null;
  if (!hydrated || ((consent !== null || dismissedWithoutCookie) && !reopened)) return null;

  return (
    <section
      aria-label="Cookie preferences"
      data-testid="marketing-consent-banner"
      className="fixed inset-x-3 bottom-16 z-40 rounded-xl border border-white/15 bg-space-900 p-4 text-sm text-white shadow-xl sm:bottom-4 sm:left-4 sm:right-auto sm:max-w-md"
    >
      <p className="leading-snug text-white/90">
        Optional analytics and marketing cookies measure how this site is used.
        They stay off until you accept, and the site works the same either way.
        See our{" "}
        <a href="/cookies" className="underline underline-offset-2 hover:text-white">
          cookie policy
        </a>
        .
      </p>
      {consent !== null ? (
        <p className="mt-2 text-white/70" data-testid="marketing-consent-current">
          Your choice: {consent === "granted" ? "accepted" : "declined"}.
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setDismissedWithoutCookie(choose("granted"))}
          className="min-h-11 rounded-full bg-white px-5 font-medium text-space-900 hover:bg-white/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          Accept
        </button>
        <button
          type="button"
          onClick={() => setDismissedWithoutCookie(choose("denied"))}
          className="min-h-11 rounded-full border border-white/40 px-5 font-medium text-white hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          Decline
        </button>
      </div>
    </section>
  );
}
