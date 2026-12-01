/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Next.js instrumentation hook (#589). Registers Sentry for the nodejs and
 * edge runtimes only when SENTRY_DSN / NEXT_PUBLIC_SENTRY_DSN is set so
 * unconfigured deploys stay zero-op (no Sentry config import).
 */

import { isSentryConfigured } from "./src/lib/sentry/init";
import { validateSecretsEncryptionKey } from "./src/lib/secrets-encryption-key-guard";

export async function register(): Promise<void> {
  const errors: string[] = [];
  if (validateSecretsEncryptionKey()) {
    errors.push('Set SECRETS_ENCRYPTION_KEY to the base64 encoding of 32 random bytes.');
  }
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertSigningSecrets } = await import("./src/lib/hmac-signing-secret");
    try { assertSigningSecrets(); } catch {
      errors.push('Set NEXTAUTH_SECRET or CLERK_SECRET_KEY.');
    }
  }
  if (errors.length) throw new Error(`Production boot configuration invalid. ${errors.join(' ')}`);

  // Content packs are Node-only; Edge middleware does not read them.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertContentPackLoads } = await import("./src/lib/content-pack-load");
    assertContentPackLoads();
  }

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
