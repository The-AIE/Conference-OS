/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { inngest } from "./client";
import { prisma } from "@/lib/db";
import { cleanupExpiredPendingRegistrationsWithClient, runInventoryTransactionWithClient } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { invalidatePublicTicketRemainingCounts } from "@/lib/public-ticket-remaining-cache";

export const expiredTicketHolds = inngest.createFunction(
  {
    id: "expired-ticket-holds",
    triggers: { cron: "*/5 * * * *" },
    concurrency: { limit: 1 },
    retries: 3,
  },
  async ({ step }) => step.run("release-expired-ticket-holds", async () => {
    let released = 0;
    let cursor: string | undefined;
    for (;;) {
      const events = await prisma.event.findMany({
        take: 100, orderBy: { id: "asc" }, select: { id: true },
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      // Existing Registration indexes lead with eventId. Keep each write
      // scoped, and retry serialization conflicts with the payment path.
      for (const event of events) {
        const count = await runInventoryTransactionWithClient(prisma, tx =>
          cleanupExpiredPendingRegistrationsWithClient(tx, { eventId: event.id }, new Date()));
        if (count > 0) invalidatePublicTicketRemainingCounts();
        released += count;
      }
      if (events.length < 100) break;
      cursor = events[events.length - 1].id;
    }
    return { released };
  }),
);
