/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
"use server";

import { createLogger } from "@/lib/logger";
import { claimCompTicket } from "@/lib/services/sponsorship";
import type { RegistrationAnswerInput } from "@/lib/registration-questions";
import { assertNotBot } from "@/lib/bot-protection";
import { assertPublicActionRateLimit } from "@/lib/rate-limit";

const log = createLogger("eventslug-sponsor-claim-actions");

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
  | { error: string; data?: undefined }
> {
  const rl = await assertPublicActionRateLimit(
    "public:sponsor-claim",
    "publicForm"
  );
  if (!rl.ok) return { error: rl.error };

  // #951: additive bot classification, checked before any DB write.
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
        ...data,
        confirmationToken,
      },
    };
  } catch (error) {
    log.error("Sponsor comp claim failed:", error instanceof Error ? error.message : "unknown");
    return {
      error:
        error instanceof Error ? error.message : "Failed to claim complimentary pass",
    };
  }
}
