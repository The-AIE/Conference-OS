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
import { initBotId } from "botid/client/core";
import { BOTID_PROTECTED_PATHS } from "./src/lib/bot-protection-paths";
import { initSentry, isSentryConfigured } from "./src/lib/sentry/init";

const active = initSentry(Sentry);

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

/** Instrument App Router navigations only when Sentry is live. */
export const onRouterTransitionStart = active
  ? Sentry.captureRouterTransitionStart
  : undefined;

// Re-export for callers that want a sync configured check on the client.
export { isSentryConfigured };
