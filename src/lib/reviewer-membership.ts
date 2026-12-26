/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { normalizeEmailAddress } from '@/lib/identity/verified-emails';

// Prisma's insensitive equals is PostgreSQL ILIKE. Escape all pattern
// characters, including the escape itself, so a verified email is literal.
// Keep the ID, email and active-state checks together in a single query.
export function reviewerMembershipFilter<T extends { clerkUserId: string } | { userId: string }>(
  identity: T, primary: string | undefined,
) {
  const email = normalizeEmailAddress(primary);
  return email ? [identity, {
    email: { equals: email.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const },
  }] : [identity];
}
