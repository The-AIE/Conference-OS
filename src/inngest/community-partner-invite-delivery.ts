/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Invitation delivery for approved community partner organizers (#891).
 *
 * | Function                          | Trigger                                   | Idempotency                          |
 * |-----------------------------------|-------------------------------------------|--------------------------------------|
 * | community-partner-invite-delivery | event `partners/application.approved`     | one delivery claim per recipient     |
 * | community-partner-invite-sweep    | cron, every 15 minutes                    | the same claims; resumes the queue   |
 *
 * Neither function is retried by Inngest. A recipient is sent under its own claim, so a second run
 * finds nothing queued for a recipient that was already sent. The sweep is the resume path after a
 * worker interruption or a lost event. The event carries ids only.
 */
import { inngest } from "@/inngest/client";
import {
  deliverApprovedOrganizers, listApplicationsAwaitingDelivery, requeueInterruptedClaims,
} from "@/lib/community-partner-invites/dispatch";
import { createLogger } from "@/lib/logger";

const log = createLogger("community-partner-invite-delivery");

export const COMMUNITY_PARTNER_APPROVED_EVENT = "partners/application.approved";
export const COMMUNITY_PARTNER_INVITE_SWEEP_CRON_ID = "community-partner-invite-sweep";
/** One sweep reads at most this many applications: 20 pages of 50. */
const SWEEP_PAGE_SIZE = 50;
const SWEEP_MAX_PAGES = 20;

/** One delivery request per application. Inngest drops a repeat of the same id for 24 hours. */
export function communityPartnerApprovedEventId(applicationId: string) {
  return `partners-application-approved:${applicationId}`;
}

/** Ask the worker to deliver. Approval has already committed, so a failure here is only logged. */
export async function requestCommunityPartnerDelivery(eventId: string, applicationId: string) {
  try {
    await inngest.send({
      name: COMMUNITY_PARTNER_APPROVED_EVENT,
      data: { eventId, applicationId },
      id: communityPartnerApprovedEventId(applicationId),
    });
    return true;
  } catch (error) {
    // The sweep picks the application up from the queue.
    log.warn("Community partner delivery request was not accepted", {
      name: error instanceof Error ? error.name : "unknown",
    });
    return false;
  }
}

export async function runCommunityPartnerDelivery(data: unknown) {
  const { eventId, applicationId } = (data ?? {}) as Record<string, unknown>;
  if (typeof eventId !== "string" || !eventId || typeof applicationId !== "string" || !applicationId) {
    return { skipped: true as const, reason: "missing_fields" };
  }
  return deliverApprovedOrganizers(eventId, applicationId);
}

export async function runCommunityPartnerSweep() {
  // Interrupted claims of every event go back to the queue first, so their applications are selected below.
  await requeueInterruptedClaims();
  let sent = 0;
  let applications = 0;
  let after: { id: string; reviewedAt: Date | null } | undefined;
  // Page by decision time. An application that stays queued behind an issue limit is passed over
  // on the next page instead of filling the first one on every sweep.
  for (let page = 0; page < SWEEP_MAX_PAGES; page += 1) {
    const waiting = await listApplicationsAwaitingDelivery(SWEEP_PAGE_SIZE, after);
    for (const application of waiting) {
      applications += 1;
      try {
        sent += (await deliverApprovedOrganizers(application.eventId, application.id)).sent;
      } catch (error) {
        log.error("Community partner sweep stopped for one application", undefined, {
          name: error instanceof Error ? error.name : "unknown",
        });
      }
    }
    if (waiting.length < SWEEP_PAGE_SIZE) break;
    after = waiting[waiting.length - 1];
  }
  return { applications, sent };
}

export const communityPartnerInviteDelivery = inngest.createFunction(
  { id: "community-partner-invite-delivery", triggers: { event: COMMUNITY_PARTNER_APPROVED_EVENT }, retries: 0 },
  async ({ event }) => runCommunityPartnerDelivery(event.data),
);

export const communityPartnerInviteSweep = inngest.createFunction(
  { id: COMMUNITY_PARTNER_INVITE_SWEEP_CRON_ID, triggers: { cron: "*/15 * * * *" }, retries: 0 },
  async () => runCommunityPartnerSweep(),
);
