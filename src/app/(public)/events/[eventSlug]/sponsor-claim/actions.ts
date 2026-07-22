/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
"use server";

import { claimCompTicket } from "@/lib/services/sponsorship";
import type { RegistrationAnswerInput } from "@/lib/registration-questions";

export async function claimSponsorCompTicketAction(input: {
  claimToken: string;
  eventSlug: string;
  firstName: string;
  lastName: string;
  email: string;
  answers?: RegistrationAnswerInput;
}): Promise<
  | { data: { registrationId: string; eventId: string; eventSlug: string }; error?: undefined }
  | { error: string; data?: undefined }
> {
  try {
    const data = await claimCompTicket(input);
    return { data };
  } catch (error) {
    console.error(
      "Sponsor comp claim failed:",
      error instanceof Error ? error.message : "unknown"
    );
    return {
      error:
        error instanceof Error ? error.message : "Failed to claim complimentary pass",
    };
  }
}
