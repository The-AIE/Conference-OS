"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { CircleHelp } from "lucide-react";
import type { MouseEvent } from "react";
import {
  getManualHrefForFeature,
  requestOpenContextualHelp,
} from "@/lib/contextual-help";
import { PROFILE_FOUND_RECORDS_HELP_FEATURE } from "@/lib/profile-found-records";

/**
 * Opens the past-event records article in the contextual help panel. The href
 * stays a real manual deep link for new-tab, modified clicks, and no-JS.
 */
export function FoundRecordsHelpLink() {
  const href =
    getManualHrefForFeature(PROFILE_FOUND_RECORDS_HELP_FEATURE) ?? "/help";

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    requestOpenContextualHelp(PROFILE_FOUND_RECORDS_HELP_FEATURE);
  };

  return (
    <a
      href={href}
      onClick={handleClick}
      data-help-feature={PROFILE_FOUND_RECORDS_HELP_FEATURE}
      className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-[#0055FF] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0055FF] focus-visible:ring-offset-2"
    >
      <CircleHelp className="h-4 w-4 shrink-0" aria-hidden="true" />
      How we link your past records
    </a>
  );
}
