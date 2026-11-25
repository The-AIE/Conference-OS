/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use client";

import { reopenMarketingConsentPrompt } from "@/lib/marketing-consent";
import { useMarketingTrackersPresent } from "@/components/analytics/marketing-trackers-context";

/** Footer control that lets a visitor change their analytics-cookie choice. */
export function CookiePreferencesButton({ className }: { className?: string }) {
  const present = useMarketingTrackersPresent();
  if (!present) return null;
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
