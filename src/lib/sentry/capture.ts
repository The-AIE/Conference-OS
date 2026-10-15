/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Optional capture helpers. Dynamic-import @sentry/nextjs only when a DSN is
 * configured so unconfigured deploys avoid the SDK path where practical.
 */

import { isSentryConfigured } from "@/lib/sentry/init";
import { deferredSentryReady } from "@/lib/sentry/lazy-client";

/**
 * Report an exception to Sentry when configured. Never throws.
 */
export async function captureException(
  error: unknown,
  context?: Record<string, unknown>
): Promise<void> {
  if (!isSentryConfigured()) return;
  try {
    // Browser: the SDK is initialized lazily (#2299); wait for it so the
    // event is not captured against an uninitialized client and dropped.
    const ready = deferredSentryReady();
    if (ready && !(await ready)) return;
    const Sentry = await import("@sentry/nextjs");
    if (context && Object.keys(context).length > 0) {
      Sentry.withScope((scope) => {
        scope.setExtras(context);
        Sentry.captureException(error);
      });
      return;
    }
    Sentry.captureException(error);
  } catch {
    // Error reporting must never break the app.
  }
}
