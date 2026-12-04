/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { RegistrationStatus } from '@prisma/client';

// Attendee participation differs from inventory: disputed tickets hold a seat
// but cannot participate. Full refunds/expired holds become CANCELLED; transfers
// change ownership, which callers must scope along with the event.
const participationByStatus = {
  PENDING: false,
  GROUP_RESERVED: false,
  CONFIRMED: true,
  CANCELLED: false,
  CHECKED_IN: true,
  DISPUTED: false,
} satisfies Record<RegistrationStatus, boolean>;

export function isActiveAttendeeStatus(status: string): boolean {
  return Object.hasOwn(participationByStatus, status) &&
    participationByStatus[status as RegistrationStatus];
}

/** Prisma queries use the same predicate as in-memory messaging checks. */
export const ACTIVE_ATTENDEE_STATUSES = (Object.keys(participationByStatus) as RegistrationStatus[])
  .filter(isActiveAttendeeStatus);

export type ActiveAttendeeRegistrationDb = {
  registration: {
    findFirst: (args: {
      where: {
        eventId: string;
        clerkUserId: string;
        status: { in: RegistrationStatus[] };
      };
      orderBy: Array<{ createdAt: 'desc' } | { id: 'desc' }>;
      select: { id: true };
    }) => Promise<{ id: string } | null>;
  };
};

/** Return the caller's newest active registration for an event. */
export function findActiveAttendeeRegistration(
  db: ActiveAttendeeRegistrationDb,
  eventId: string,
  clerkUserId: string
): Promise<{ id: string } | null> {
  return db.registration.findFirst({
    where: {
      eventId,
      clerkUserId,
      status: { in: ACTIVE_ATTENDEE_STATUSES },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
}
