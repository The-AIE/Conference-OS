/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { inngest } from "./client";
import { prisma } from "@/lib/db";

/**
 * Hello-world / infra-check function (NEXT.md 1.6). Runs hourly and writes
 * a DomainEvent row via the transactional-outbox model (schema-delta §G)
 * so we have a cheap, always-on signal that the Inngest wiring (cron
 * trigger → function execution → DB write) is actually working end to end.
 */
export const heartbeat = inngest.createFunction(
  { id: "app-health-heartbeat", triggers: { cron: "0 * * * *" } },
  async ({ step }) => {
    const event = await step.run("write-domain-event", async () => {
      return prisma.domainEvent.create({
        data: {
          name: "app.health.heartbeat",
          payload: { source: "inngest", at: new Date().toISOString() },
          actorType: "SYSTEM",
          dispatchedAt: new Date(),
        },
      });
    });

    return { domainEventId: event.id };
  }
);

export const functions = [heartbeat];
