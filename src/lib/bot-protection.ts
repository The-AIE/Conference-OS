/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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

/**
 * `classifier_error` is only produced when `failClosedOnError` is set and
 * the check cannot be evaluated: `checkBotId` throws, or the resolved value
 * is not an object whose `isBot` is exactly a boolean. `bot` is `isBot`
 * exactly `true` on that same path. Default callers omit `reason` and keep
 * `{ ok: false, error }`.
 */
export type BotDenialReason = "bot" | "classifier_error";

export type BotProtectionResult =
  | { ok: true }
  | { ok: false; error: string; reason?: BotDenialReason };

const BOT_BLOCKED_MESSAGE =
  "This request looks automated and was blocked. If you're a real person seeing this, please try again or contact the organizers.";

export type AssertNotBotOptions = {
  /**
   * When the check cannot be evaluated, reject instead of allowing.
   * That is a thrown `checkBotId`, or a resolved value whose `isBot` is
   * not exactly boolean true or false. Default false preserves #951:
   * BotID is additive and must not lock out a legitimate user when the
   * classifier itself errors. Anonymous bug reports pass true (#2341):
   * an unevaluable check must not allow the write.
   */
  failClosedOnError?: boolean;
};

const BOT_CHECK_FAILED_MESSAGE =
  "We couldn't verify this request. Please try again in a moment.";

/**
 * BotID's types say `isBot` is boolean. The installed runtime copies the
 * classifier field through without that check, so a falsy non-boolean
 * (`null`, a missing field, `0`) would otherwise fail open.
 */
function isBooleanIsBot(value: unknown): value is { isBot: boolean } {
  if (typeof value !== "object" || value === null) return false;
  return typeof (value as { isBot?: unknown }).isBot === "boolean";
}

/**
 * Returns `{ ok: false }` when BotID positively classifies the current
 * request as a bot. A classifier error is `{ ok: true }` (fail open)
 * unless `failClosedOnError` is set. That path stays fail-closed, but it
 * is not a bot verdict: `{ ok: false, reason: "classifier_error" }` when
 * the check throws or `isBot` is not exactly a boolean, versus
 * `{ ok: false, reason: "bot" }` when `isBot` is exactly `true`.
 * Default callers do not receive `reason` and still use truthiness.
 */
export async function assertNotBot(
  options?: AssertNotBotOptions,
): Promise<BotProtectionResult> {
  const failClosed = options?.failClosedOnError === true;
  try {
    const verification = await checkBotId();
    if (failClosed && !isBooleanIsBot(verification)) {
      logWarn("bot_protection_check_failed", {
        scope: "bot-protection",
        code: "BOT_PROTECTION_CHECK_FAILED",
        reason: "malformed classifier result",
        failClosedOnError: true,
      });
      return {
        ok: false,
        error: BOT_CHECK_FAILED_MESSAGE,
        reason: "classifier_error",
      };
    }
    if (verification.isBot) {
      return failClosed
        ? { ok: false, error: BOT_BLOCKED_MESSAGE, reason: "bot" }
        : { ok: false, error: BOT_BLOCKED_MESSAGE };
    }
    return { ok: true };
  } catch (error) {
    logWarn("bot_protection_check_failed", {
      scope: "bot-protection",
      code: "BOT_PROTECTION_CHECK_FAILED",
      reason: error instanceof Error ? error.message : String(error),
      failClosedOnError: failClosed,
    });
    if (failClosed) {
      return {
        ok: false,
        error: BOT_CHECK_FAILED_MESSAGE,
        reason: "classifier_error",
      };
    }
    return { ok: true };
  }
}
