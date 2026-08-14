/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Fire-and-forget Inngest dispatch for Beehiiv webinar registrant sync (#469).
 * Never throws — registration/UX paths stay green when Inngest is down.
 */

import { createLogger } from "@/lib/logger";
import { inngest } from "@/inngest/client";
import {
  WEBINAR_REGISTRANT_PUSH_REQUESTED,
  WEBINAR_REGISTRANT_RECONCILE_REQUESTED,
  type WebinarRegistrantPushData,
  type WebinarRegistrantReconcileData,
} from "@/lib/esp/webinar-registrant-events";
import { autoEnrollVirtualRegistrationsForRegistration } from "@/lib/esp/webinar-registrant-sync";

const log = createLogger("lib-esp-webinar-registrant-dispatch");

/**
 * Enqueue an idempotent Beehiiv push for one VirtualRegistration.
 * Returns true when the event was accepted by Inngest.
 */
export async function enqueueBeehiivRegistrantPush(
  virtualRegistrationId: string,
): Promise<boolean> {
  const id = virtualRegistrationId?.trim();
  if (!id) return false;

  const payload: WebinarRegistrantPushData = {
    virtualRegistrationId: id,
  };

  try {
    await inngest.send({
      name: WEBINAR_REGISTRANT_PUSH_REQUESTED,
      data: payload,
      // Deduplicate concurrent enqueues for the same row.
      id: `beehiiv-vr-push-${id}`,
    });
    return true;
  } catch (error) {
    log.error("[webinar-registrant-sync] enqueue push failed", JSON.stringify({
              virtualRegistrationId: id,
              error: error instanceof Error ? error.message : "unknown",
            }));
    return false;
  }
}

/**
 * Enqueue a reconcile (Beehiiv → COS) for one session or all sessions.
 */
export async function enqueueBeehiivRegistrantReconcile(
  virtualSessionId?: string,
): Promise<boolean> {
  const payload: WebinarRegistrantReconcileData = {};
  if (virtualSessionId?.trim()) {
    payload.virtualSessionId = virtualSessionId.trim();
  }

  try {
    await inngest.send({
      name: WEBINAR_REGISTRANT_RECONCILE_REQUESTED,
      data: payload,
      id: payload.virtualSessionId
        ? `beehiiv-vr-reconcile-${payload.virtualSessionId}`
        : undefined,
    });
    return true;
  } catch (error) {
    log.error("[webinar-registrant-sync] enqueue reconcile failed", JSON.stringify({
              virtualSessionId: payload.virtualSessionId ?? null,
              error: error instanceof Error ? error.message : "unknown",
            }));
    return false;
  }
}

/**
 * After a Registration is CONFIRMED: auto-create VirtualRegistration rows for
 * Beehiiv-backed virtual sessions (virtual tickets) and enqueue pushes.
 * Never throws.
 */
export async function onRegistrationConfirmedForWebinarSync(
  registrationId: string,
): Promise<{
  enqueued: number;
  virtualRegistrationIds: string[];
  skippedReason?: string;
}> {
  try {
    const enroll = await autoEnrollVirtualRegistrationsForRegistration(
      registrationId,
    );
    if (enroll.skippedReason && enroll.virtualRegistrationIds.length === 0) {
      return {
        enqueued: 0,
        virtualRegistrationIds: [],
        skippedReason: enroll.skippedReason,
      };
    }

    let enqueued = 0;
    for (const vrId of enroll.virtualRegistrationIds) {
      const ok = await enqueueBeehiivRegistrantPush(vrId);
      if (ok) enqueued += 1;
    }
    return {
      enqueued,
      virtualRegistrationIds: enroll.virtualRegistrationIds,
      skippedReason: enroll.skippedReason,
    };
  } catch (error) {
    log.error("[webinar-registrant-sync] onRegistrationConfirmed failed", JSON.stringify({
              registrationId,
              error: error instanceof Error ? error.message : "unknown",
            }));
    return { enqueued: 0, virtualRegistrationIds: [] };
  }
}
