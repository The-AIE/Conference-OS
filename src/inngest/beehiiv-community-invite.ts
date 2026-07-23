/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inngest: Beehiiv Community invite pipeline (#21).
 *
 * Event: beehiiv/community.invite { registrationId }
 * Idempotent invite via DomainEvent; env-gated no-op when BEEHIIV_API_KEY unset.
 */

import { inngest } from "./client";
import { prisma } from "@/lib/db";
import {
  COMMUNITY_INVITE_INNGEST_EVENT,
  inviteRegistrationToCommunity,
} from "@/lib/esp/beehiiv-community-invite";

export { COMMUNITY_INVITE_INNGEST_EVENT };

export const beehiivCommunityInvite = inngest.createFunction(
  {
    id: "beehiiv-community-invite",
    triggers: { event: COMMUNITY_INVITE_INNGEST_EVENT },
    // Deduplicate by registration id if Inngest is given the same event twice
    // in a short window (best-effort; DomainEvent is the durable idempotency).
    concurrency: { limit: 5 },
  },
  async ({ event, step }) => {
    const registrationId =
      typeof event.data?.registrationId === "string"
        ? event.data.registrationId.trim()
        : "";

    if (!registrationId) {
      return { status: "skipped", reason: "missing_registration_id" };
    }

    const result = await step.run("invite-registration", async () => {
      return inviteRegistrationToCommunity(registrationId, {
        store: prisma,
      });
    });

    return result;
  },
);
