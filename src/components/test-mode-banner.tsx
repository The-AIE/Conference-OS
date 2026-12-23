"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Read the display-only cos-test-mode-active cookie after this component mounts so the server render
 * and first client render both emit no banner. The root layout persists across router refreshes, so
 * its latest server cookie value is only a change signal that makes the mounted component re-read and
 * validate document.cookie. Neither value carries identity or authorization. Keep overridden sessions
 * visibly distinct as described in src/lib/test-mode.ts.
 */

import { FlaskConical } from "lucide-react";
import { useEffect, useState } from "react";
import {
  isTestModeUiCookieActive,
  readTestModeUiCookieClient,
  TEST_PERSONA_LABELS,
  type TestPersonaKey,
} from "@/lib/test-mode";

export function TestModeBanner({
  serverCookieValue,
}: {
  serverCookieValue: string | null;
}) {
  const [persona, setPersona] = useState<TestPersonaKey | null>(null);

  useEffect(() => {
    const rawCookie = readTestModeUiCookieClient();
    const validatedPersona = isTestModeUiCookieActive(rawCookie)
      ? rawCookie
      : null;
    let mounted = true;

    queueMicrotask(() => {
      if (mounted) setPersona(validatedPersona);
    });

    return () => {
      mounted = false;
    };
  }, [serverCookieValue]);

  if (!persona) return null;

  return (
    <div
      role="status"
      className="sticky top-0 z-[60] flex items-center justify-center gap-2 bg-fuchsia-700 px-3 py-1.5 text-center text-sm font-semibold text-white"
    >
      <FlaskConical className="h-4 w-4 shrink-0" aria-hidden={true} />
      <span>
        TEST MODE — acting as {TEST_PERSONA_LABELS[persona]}. Not a real
        user.
      </span>
    </div>
  );
}
