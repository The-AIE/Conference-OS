"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Sitewide "TEST MODE" indicator (#742). Mirrors `SitewideDemoIndicator`
 * (`./demo-discovery.tsx`): reads the non-httpOnly, display-only
 * `cos-test-mode-active` cookie directly during render so SPA navigations
 * re-check without a setState-in-effect round trip. Carries no identity and
 * is never treated as authorization — see `src/lib/test-mode.ts`'s module
 * docstring. Rendered persistently, sitewide, whenever active, so a
 * bypassed session is never mistaken for a real one (#742 acceptance
 * criteria).
 */

import { FlaskConical } from "lucide-react";
import {
  isTestModeUiCookieActive,
  readTestModeUiCookieClient,
  TEST_PERSONA_LABELS,
} from "@/lib/test-mode";

export function TestModeBanner() {
  const rawCookie = readTestModeUiCookieClient();
  if (!isTestModeUiCookieActive(rawCookie)) return null;

  return (
    <div
      role="status"
      className="sticky top-0 z-[60] flex items-center justify-center gap-2 bg-fuchsia-700 px-3 py-1.5 text-center text-sm font-semibold text-white"
    >
      <FlaskConical className="h-4 w-4 shrink-0" aria-hidden={true} />
      <span>
        TEST MODE — acting as {TEST_PERSONA_LABELS[rawCookie]}. Not a real
        user.
      </span>
    </div>
  );
}
