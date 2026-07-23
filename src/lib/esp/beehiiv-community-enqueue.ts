/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Best-effort enqueue of Beehiiv Community invite after registration confirm.
 * Never throws — registration UX must not fail if Inngest / community is down.
 */

import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/db";
import {
  BEEHIIV_COMMUNITY_INTEGRATION_ID,
} from "@/lib/esp/beehiiv-community-config";
import {
  COMMUNITY_INVITE_INNGEST_EVENT,
  shouldEnqueueCommunityInvite,
} from "@/lib/esp/beehiiv-community-invite";

/**
 * After a registration is CONFIRMED, enqueue a community invite when the
 * beehiiv_community EventIntegration is enabled with inviteOnRegistration.
 */
export async function enqueueCommunityInviteIfNeeded(input: {
  registrationId: string;
  eventId: string;
  status: string;
}): Promise<{ enqueued: boolean; reason?: string }> {
  try {
    if (
      input.status !== "CONFIRMED" &&
      input.status !== "CHECKED_IN"
    ) {
      return { enqueued: false, reason: "not_confirmed" };
    }

    const [row, event] = await Promise.all([
      prisma.eventIntegration.findUnique({
        where: {
          eventId_integrationId: {
            eventId: input.eventId,
            integrationId: BEEHIIV_COMMUNITY_INTEGRATION_ID,
          },
        },
        select: { enabled: true, config: true },
      }),
      prisma.event.findUnique({
        where: { id: input.eventId },
        select: { espEnabled: true },
      }),
    ]);

    if (
      !row ||
      !shouldEnqueueCommunityInvite({
        integrationEnabled: row.enabled,
        config: row.config,
        registrationStatus: input.status,
        espEnabled: event?.espEnabled ?? false,
      })
    ) {
      return { enqueued: false, reason: "not_enabled" };
    }

    await inngest.send({
      name: COMMUNITY_INVITE_INNGEST_EVENT,
      data: { registrationId: input.registrationId },
    });

    return { enqueued: true };
  } catch (err) {
    console.error(
      "[beehiiv-community] enqueue invite failed (registration still complete):",
      err instanceof Error ? err.message : "unknown",
    );
    return { enqueued: false, reason: "enqueue_error" };
  }
}
