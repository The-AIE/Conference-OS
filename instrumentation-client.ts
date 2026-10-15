/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Browser Sentry init (Next.js instrumentation-client convention).
 * The SDK loads when the browser is idle (#2299) and no-ops without a DSN,
 * so behavior matches an unconfigured deploy.
 */

import { initBotId } from "botid/client/core";
import { BOTID_PROTECTED_PATHS } from "./src/lib/bot-protection-paths";
import { isSentryConfigured } from "./src/lib/sentry/init";
import { startDeferredSentry } from "./src/lib/sentry/lazy-client";

const sentry = startDeferredSentry(() => import("@sentry/nextjs"));

/**
 * Vercel BotID (#951) — Phase 1 highest-risk public flows. Path list lives
 * in `src/lib/bot-protection-paths.ts` (shared with its own route-contract
 * test) — see that file for the full custom-domain-coverage rationale. No-
 * ops on non-Vercel deploys and always classifies `isBot: false` in local
 * dev unless `developmentOptions` is set on the server-side `checkBotId()`
 * call (not used here) — see `src/lib/bot-protection.ts` for the
 * server-side check.
 */
initBotId({
  protect: BOTID_PROTECTED_PATHS.map(({ path, method }) => ({ path, method })),
});

/** Instrument App Router navigations once Sentry is live; a no-op before. */
export const onRouterTransitionStart = sentry.onRouterTransitionStart;

// Re-export for callers that want a sync configured check on the client.
export { isSentryConfigured };
