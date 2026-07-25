/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Next.js instrumentation hook (#589). Registers Sentry for the nodejs and
 * edge runtimes only when SENTRY_DSN / NEXT_PUBLIC_SENTRY_DSN is set so
 * unconfigured deploys stay zero-op (no Sentry config import).
 */

import { isSentryConfigured } from "./src/lib/sentry/init";
import { assertSecretsEncryptionKey } from "./src/lib/secrets-encryption-key-guard";

export async function register(): Promise<void> {
  // Issue #637: fail production boot if SECRETS_ENCRYPTION_KEY is missing or
  // invalid so sealSecret/sealField cannot silently store plaintext. No-ops
  // outside production (VERCEL_ENV / NEXT_PUBLIC_APP_ENV).
  assertSecretsEncryptionKey();

  if (!isSentryConfigured()) return;

  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

/**
 * Capture errors from Server Components, middleware, and proxies.
 * No-op when Sentry is unconfigured (avoids loading the SDK).
 */
export async function onRequestError(
  error: unknown,
  request: {
    path: string;
    method: string;
    headers: Record<string, string | string[] | undefined>;
  },
  errorContext: {
    routerKind: "Pages Router" | "App Router";
    routePath: string;
    routeType: string;
    renderSource?: string;
    revalidateReason?: "on-demand" | "stale" | string;
  }
): Promise<void> {
  if (!isSentryConfigured()) return;
  const Sentry = await import("@sentry/nextjs");
  // Sentry's RequestInfo/ErrorContext types track Next's instrumentation hook.
  Sentry.captureRequestError(
    error,
    request as Parameters<typeof Sentry.captureRequestError>[1],
    errorContext as Parameters<typeof Sentry.captureRequestError>[2]
  );
}
