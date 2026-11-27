"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Read the display-only cos-test-mode-active cookie during render so SPA navigation refreshes the
 * persistent sitewide indicator. It carries no identity or authorization; keep overridden sessions
 * visibly distinct as described in src/lib/test-mode.ts.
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
