/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use server";

import { createLogger } from "@/lib/logger";
import { claimCompTicket } from "@/lib/services/sponsorship";
import type { RegistrationAnswerInput } from "@/lib/registration-questions";
import { assertNotBot } from "@/lib/bot-protection";
import { assertPublicActionRateLimit } from "@/lib/rate-limit";
import { AlreadyRegisteredError } from "@/lib/registrations/existing";
import { respondToDuplicateRegistration } from "@/lib/registrations/duplicate-response";
import { getCurrentUserOrTestIdentity } from "@/lib/test-mode-server";

const log = createLogger("eventslug-sponsor-claim-actions");

// server-action-guard: public — public page /events/[eventSlug]/sponsor-claim rate-limits public:sponsor-claim and rejects bots before claiming a comp ticket
export async function claimSponsorCompTicketAction(input: {
  claimToken: string;
  eventSlug: string;
  firstName: string;
  lastName: string;
  email: string;
  answers?: RegistrationAnswerInput;
}): Promise<
  | {
      data: {
        registrationId: string;
        eventId: string;
        eventSlug: string;
        confirmationToken: string | null;
      };
      error?: undefined;
    }
  | { error: string; code?: "ALREADY_REGISTERED"; data?: undefined }
> {
  const rl = await assertPublicActionRateLimit(
    "public:sponsor-claim",
    "publicForm"
  );
  if (!rl.ok) return { error: rl.error };

  // Classify bots before writing a sponsor comp claim.
  const bot = await assertNotBot();
  if (!bot.ok) return { error: bot.error };

  try {
    const data = await claimCompTicket(input);
    const { issueConfirmationToken } = await import("@/lib/confirmation-token");
    const confirmationToken = issueConfirmationToken(
      data.registrationId,
      data.eventSlug
    );
    return {
      data: {
        registrationId: data.registrationId,
        eventId: data.eventId,
        eventSlug: data.eventSlug,
        confirmationToken,
      },
    };
  } catch (error) {
    if (error instanceof AlreadyRegisteredError) {
      // Every caller gets the same duplicate response and recovery guidance goes only to the stored
      // email address. The helper computes verifiedOwner, but this flow intentionally discards it.
      const actor = await getCurrentUserOrTestIdentity().catch(() => null);
      const { error: message, code } = respondToDuplicateRegistration(error, actor, input.email);
      return { error: message, code };
    }
    log.error("Sponsor comp claim failed:", error instanceof Error ? error.message : "unknown");
    return {
      error:
        error instanceof Error ? error.message : "Failed to claim complimentary pass",
    };
  }
}
