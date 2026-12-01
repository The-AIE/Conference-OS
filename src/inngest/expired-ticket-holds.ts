/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { inngest } from "./client";
import { cleanupExpiredPendingRegistrations } from "@/app/(public)/events/[eventSlug]/register/inventory";

export const expiredTicketHolds = inngest.createFunction(
  {
    id: "expired-ticket-holds",
    triggers: { cron: "*/5 * * * *" },
    concurrency: { limit: 1 },
    retries: 3,
  },
  async ({ step }) => step.run("release-expired-ticket-holds", async () => ({
    released: await cleanupExpiredPendingRegistrations(),
  })),
);
