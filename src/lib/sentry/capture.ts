/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Optional capture helpers. Dynamic-import @sentry/nextjs only when a DSN is
 * configured so unconfigured deploys avoid the SDK path where practical.
 */

import { isSentryConfigured } from "@/lib/sentry/init";

/**
 * Report an exception to Sentry when configured. Never throws.
 */
export async function captureException(
  error: unknown,
  context?: Record<string, unknown>
): Promise<void> {
  if (!isSentryConfigured()) return;
  try {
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
