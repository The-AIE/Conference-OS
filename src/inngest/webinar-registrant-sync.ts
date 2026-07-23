/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inngest jobs for VirtualRegistration ↔ Beehiiv webinar registrant sync (#469).
 *
 * - Push: event-driven, idempotent per virtualRegistrationId, retries on error.
 * - Reconcile: event-driven (single session or all) + daily cron.
 *
 * Failures write EspSync FAILED rows (organizer-visible) and never bubble as
 * user-facing 500s on registration paths (dispatch is fire-and-forget).
 */

import { inngest } from "@/inngest/client";
import {
  WEBINAR_REGISTRANT_PUSH_REQUESTED,
  WEBINAR_REGISTRANT_RECONCILE_REQUESTED,
  type WebinarRegistrantPushData,
  type WebinarRegistrantReconcileData,
} from "@/lib/esp/webinar-registrant-events";
import {
  pullBeehiivRegistrantsForSession,
  pushVirtualRegistrationToBeehiiv,
  reconcileAllBeehiivWebinarRegistrants,
} from "@/lib/esp/webinar-registrant-sync";

export const webinarRegistrantPush = inngest.createFunction(
  {
    id: "webinar-registrant-beehiiv-push",
    triggers: { event: WEBINAR_REGISTRANT_PUSH_REQUESTED },
    // One in-flight push per VirtualRegistration (re-sends are safe no-ops).
    idempotency: "event.data.virtualRegistrationId",
    retries: 4,
  },
  async ({ event, step }) => {
    const data = event.data as WebinarRegistrantPushData;
    const virtualRegistrationId = data.virtualRegistrationId?.trim();
    if (!virtualRegistrationId) {
      return { skipped: true as const, reason: "missing_id" };
    }

    const result = await step.run("push-to-beehiiv", async () => {
      return pushVirtualRegistrationToBeehiiv(virtualRegistrationId);
    });

    // Retry transient Beehiiv errors via Inngest; skip/consent/not_supported
    // should not burn retries forever.
    if (result.status === "failed" && result.reason === "error") {
      throw new Error(result.message);
    }

    return result;
  },
);

export const webinarRegistrantReconcile = inngest.createFunction(
  {
    id: "webinar-registrant-beehiiv-reconcile",
    triggers: { event: WEBINAR_REGISTRANT_RECONCILE_REQUESTED },
    retries: 3,
  },
  async ({ event, step }) => {
    const data = (event.data ?? {}) as WebinarRegistrantReconcileData;
    const sessionId = data.virtualSessionId?.trim();

    if (sessionId) {
      return step.run("pull-session", async () => {
        return pullBeehiivRegistrantsForSession(sessionId);
      });
    }

    return step.run("pull-all-beehiiv-sessions", async () => {
      return reconcileAllBeehiivWebinarRegistrants();
    });
  },
);

/**
 * Daily reconcile of all Beehiiv-linked virtual sessions (UTC 14:00).
 * Complements event-driven reconcile for operator/manual triggers.
 */
export const webinarRegistrantDailyReconcile = inngest.createFunction(
  {
    id: "webinar-registrant-beehiiv-daily-reconcile",
    triggers: { cron: "0 14 * * *" },
    retries: 2,
  },
  async ({ step }) => {
    return step.run("pull-all-beehiiv-sessions", async () => {
      return reconcileAllBeehiivWebinarRegistrants();
    });
  },
);
