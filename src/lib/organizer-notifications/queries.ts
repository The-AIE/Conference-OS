/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from "@prisma/client";

/** NOT EXISTS precedes LIMIT so notified rows cannot starve later arrivals.
 * Keep the activation boundary fixed: payment may confirm days after creation.
 */
export function organizerNotificationCandidatesQuery(
  eventId: string,
  kind: "registration" | "webinar" | "cfp",
  since: string,
): Prisma.Sql {
  const prefix = `organizer-mail:${kind}:`;
  const cutoff = new Date(since);
  if (kind === "registration") {
    return Prisma.sql`
      SELECT r.id, r."firstName", r."lastName", t.name AS detail
      FROM "Registration" r JOIN "TicketType" t ON t.id = r."ticketTypeId"
      WHERE r."eventId" = ${eventId} AND r."createdAt" >= ${cutoff}
        AND r.status::text IN ('CONFIRMED', 'GROUP_RESERVED', 'CHECKED_IN')
        AND NOT EXISTS (SELECT 1 FROM "DomainEvent" d WHERE d.id = ${prefix} || r.id)
      ORDER BY r."createdAt", r.id LIMIT 50`;
  }
  if (kind === "webinar") {
    return Prisma.sql`
      SELECT r.id, r."firstName", r."lastName", s.title AS detail
      FROM "VirtualRegistration" r
      JOIN "VirtualSession" v ON v.id = r."virtualSessionId"
      JOIN "Session" s ON s.id = v."sessionId"
      WHERE s."eventId" = ${eventId} AND r."createdAt" >= ${cutoff}
        AND NOT EXISTS (SELECT 1 FROM "DomainEvent" d WHERE d.id = ${prefix} || r.id)
      ORDER BY r."createdAt", r.id LIMIT 50`;
  }
  // CFP has no draft status. A proposal reviewed before the poll still counts.
  return Prisma.sql`
    SELECT r.id, r."firstName", r."lastName", r."talkTitle" AS detail
    FROM "CfpSubmission" r
    WHERE r."eventId" = ${eventId} AND r."createdAt" >= ${cutoff}
      AND NOT EXISTS (SELECT 1 FROM "DomainEvent" d WHERE d.id = ${prefix} || r.id)
    ORDER BY r."createdAt", r.id LIMIT 50`;
}
