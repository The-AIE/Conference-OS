/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Browser Sentry init (Next.js instrumentation-client convention).
 * initSentry no-ops without a DSN so behavior matches an unconfigured deploy.
 */

import * as Sentry from "@sentry/nextjs";
import { initSentry, isSentryConfigured } from "./src/lib/sentry/init";

const active = initSentry(Sentry);

/** Instrument App Router navigations only when Sentry is live. */
export const onRouterTransitionStart = active
  ? Sentry.captureRouterTransitionStart
  : undefined;

// Re-export for callers that want a sync configured check on the client.
export { isSentryConfigured };
