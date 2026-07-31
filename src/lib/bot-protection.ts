/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Vercel BotID bot-classification guardrail (#951).
 *
 * Additive on top of existing rate-limiting (`src/lib/rate-limit.ts`) and
 * honeypot fields — never a replacement. `checkBotId()` reads the
 * classification signal BotID's client-side challenge (wired in
 * `instrumentation-client.ts` via `initBotId({ protect: [...] })`) attaches
 * to matching requests.
 *
 * IMPORTANT — a path NOT listed in that `protect` array does NOT reliably
 * classify as not-a-bot: that guarantee only holds outside
 * `NODE_ENV=production` (BotID's SDK short-circuits to `isBot: false` in
 * dev/CI, which is why this is always safe to call in tests). In a real
 * production deploy, a request to an unlisted/misconfigured path is missing
 * the expected client-challenge signal, which Vercel's classifier can
 * itself treat as suspicious — i.e. calling this on an unprotected flow can
 * make things WORSE (false-positive blocks), not neutral. Every flow this
 * is called from must have a matching `protect` entry for BOTH the
 * canonical `/events/{slug}/...` path AND, where the flow is reachable via
 * `Event.customDomain`'s middleware path rewrite (`mapCustomDomainPath` —
 * a rewrite, so the browser-visible URL stays the short one), the
 * short-path equivalent. See the `protect` array's own comments in
 * `instrumentation-client.ts` for the concrete list.
 *
 * Fails OPEN on any classification error (unconfigured deploy, non-Vercel
 * host, local dev without `developmentOptions`, or a request-context
 * unavailable in a build/test environment): the acceptance bar for #951 is
 * "no false-positive lockout for legitimate users," and this must never
 * become the sole gate on a flow — the existing rate limiter's
 * fail-closed/fail-open-by-route-class policy already covers abuse defense
 * when BotID itself cannot classify a request.
 */

import "server-only";
import { checkBotId } from "botid/server";
import { logWarn } from "@/lib/logger";

export type BotProtectionResult = { ok: true } | { ok: false; error: string };

const BOT_BLOCKED_MESSAGE =
  "This request looks automated and was blocked. If you're a real person seeing this, please try again or contact the organizers.";

/**
 * Returns `{ ok: false }` only when BotID positively classifies the current
 * request as a bot. Any error while checking classifies as `{ ok: true }`
 * (fail open) rather than blocking a real user or an unconfigured
 * environment.
 */
export async function assertNotBot(): Promise<BotProtectionResult> {
  try {
    const verification = await checkBotId();
    if (verification.isBot) {
      return { ok: false, error: BOT_BLOCKED_MESSAGE };
    }
    return { ok: true };
  } catch (error) {
    logWarn("bot_protection_check_failed", {
      scope: "bot-protection",
      code: "BOT_PROTECTION_CHECK_FAILED",
      reason: error instanceof Error ? error.message : String(error),
    });
    return { ok: true };
  }
}
