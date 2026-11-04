/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { inngest } from "./client";
import {
  deliverOrganizerNotification,
  listOrganizerNotificationEvents,
  listPendingOrganizerNotifications,
  queueOrganizerNotifications,
} from "@/lib/organizer-notifications/delivery";

export const organizerEmailNotifications = inngest.createFunction(
  {
    id: "organizer-email-notifications",
    triggers: { cron: "* * * * *" },
    concurrency: { limit: 1 },
    retries: 3,
  },
  async ({ step }) => {
    const eventIds = await step.run(
      "enabled-events",
      listOrganizerNotificationEvents,
    );
    let queued = 0;
    for (const eventId of eventIds) {
      queued += await step.run(`queue-${eventId}`, () =>
        queueOrganizerNotifications(eventId),
      );
    }
    const pending = await step.run(
      "pending-deliveries",
      listPendingOrganizerNotifications,
    );
    const results = { queued, sent: 0, failed: 0, skipped: 0 };
    for (const id of pending) {
      const status = await step.run(`deliver-${id}`, () =>
        deliverOrganizerNotification(id),
      );
      results[status]++;
    }
    return results;
  },
);
