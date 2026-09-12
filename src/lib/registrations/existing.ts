/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #2001 PR 3: duplicate guard for every path that adds a Registration.
 *
 * No DB unique constraint backs this yet (that needs a data audit and a
 * migration). Callers pass their inventory transaction client so the check
 * and the create share one SERIALIZABLE transaction.
 */

import { RegistrationStatus, type Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { findIdsByEmail } from '@/lib/people/email-match';
import { normalizeEmail } from '@/lib/people/normalize';

export const ALREADY_REGISTERED_CODE = 'ALREADY_REGISTERED' as const;

export const ALREADY_REGISTERED_MESSAGE =
  "You're already registered for this event with this email. We've sent your ticket details to that address.";

/**
 * The only statuses that block another registration for the same email.
 * PENDING (an unpaid card checkout or unpaid invoice), GROUP_RESERVED (an
 * unclaimed group seat) and CANCELLED (including refunds) never do.
 */
export const DUPLICATE_BLOCKING_STATUSES: RegistrationStatus[] = [
  RegistrationStatus.CONFIRMED,
  RegistrationStatus.CHECKED_IN,
  RegistrationStatus.DISPUTED,
];

export const DUPLICATE_REGISTRATION_ORGANIZER_MESSAGE =
  'This person already has an active registration for this event under the same email, so no second ticket was created.';

export class AlreadyRegisteredError extends Error {
  readonly code = ALREADY_REGISTERED_CODE;
  constructor(readonly existingRegistrationId: string) {
    super(ALREADY_REGISTERED_MESSAGE);
    this.name = 'AlreadyRegisteredError';
  }
}

type RegistrationReader = Pick<Prisma.TransactionClient, 'registration' | '$queryRaw'>;

/**
 * Active = CONFIRMED, CHECKED_IN or DISPUTED. An unpaid PENDING registration
 * never counts, live hold or not: someone who cancels Stripe checkout comes
 * back to the form and must be able to try again. Their old hold keeps its
 * inventory until it expires, as before. Refunds end as CANCELLED (there is
 * no REFUNDED status). Unclaimed group-seat placeholders are excluded too,
 * whatever their status, because they carry the purchaser's email rather than
 * an attendee's. `emailMatchIds` come from findIdsByEmail: literal equality
 * on the lowercased email trimmed like JavaScript's trim (normalizedEmailSql),
 * never Prisma's wildcard ILIKE.
 */
export function activeRegistrationWhere(
  eventId: string,
  emailMatchIds: string[],
): Prisma.RegistrationWhereInput {
  return {
    eventId,
    id: { in: emailMatchIds },
    status: { in: DUPLICATE_BLOCKING_STATUSES },
    NOT: { groupSeat: { is: { claimedAt: null } } },
  };
}

export async function findActiveRegistration(
  eventId: string,
  email: string | null | undefined,
  db: RegistrationReader = prisma,
): Promise<{ id: string; clerkUserId: string | null; status: RegistrationStatus } | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const emailMatchIds = await findIdsByEmail('Registration', eventId, [normalized], db);
  if (emailMatchIds.length === 0) return null;
  return db.registration.findFirst({
    where: activeRegistrationWhere(eventId, emailMatchIds),
    select: { id: true, clerkUserId: true, status: true },
    orderBy: { createdAt: 'asc' },
  });
}

/** Throws AlreadyRegisteredError when (event, email) already has an active row. */
export async function assertNoActiveRegistration(
  eventId: string,
  email: string | null | undefined,
  db: RegistrationReader = prisma,
): Promise<void> {
  const existing = await findActiveRegistration(eventId, email, db);
  if (existing) throw new AlreadyRegisteredError(existing.id);
}
