/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Supplement rate limits and honeypots with BotID classification. Every caller must have matching
 * canonical and custom-domain protect entries in instrumentation-client.ts so missing production
 * challenge signals do not falsely block legitimate users. Classification errors fail open by
 * default because BotID is supplemental;
 * routes requiring strict handling explicitly opt into failClosedOnError.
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
   * Reject unevaluable checks when enabled, including thrown calls and nonboolean isBot results. The
   * default tolerates classifier outages, while anonymous bug reporting opts in so no write bypasses
   * classification.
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
