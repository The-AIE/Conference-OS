/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use client";

import { useMarketingTrackersPresent } from "./marketing-trackers-context";
import { reopenMarketingConsentPrompt } from "@/lib/marketing-consent";

/** Footer control that lets a visitor change their analytics-cookie choice. */
export function CookiePreferencesButton({ className }: { className?: string }) {
  const trackingAllowed = useMarketingTrackersPresent();
  if (!trackingAllowed) return null;
  return (
    <button
      type="button"
      data-testid="cookie-preferences-button"
      onClick={reopenMarketingConsentPrompt}
      className={className}
    >
      Cookie preferences
    </button>
  );
}
