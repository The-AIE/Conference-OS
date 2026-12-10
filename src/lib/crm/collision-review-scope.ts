/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import type { Prisma } from "@prisma/client";

/**
 * Existing site-admin queues also review eventless and deleted-event rows on main.
 * Exclude other live events without stranding those rows or rewriting their stored scope.
 * Call only with server-resolved context after authorization, outside a write transaction.
 */
export async function collisionReviewEventScope(
  eventId: string | null,
  db: Pick<Prisma.TransactionClient, "event">,
): Promise<Prisma.CrmContactCollisionWhereInput[]> {
  if (eventId === null) return [{ incomingEventId: null }];
  const otherEvents = await db.event.findMany({
    where: { id: { not: eventId } },
    select: { id: true },
  });
  return [
    { incomingEventId: null },
    { incomingEventId: { notIn: otherEvents.map(({ id }) => id) } },
  ];
}
