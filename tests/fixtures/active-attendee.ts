/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { RegistrationStatus } from '@prisma/client';

// Exhaustive expectations, independent of the production predicate.
export const attendeeStatusCases = {
  PENDING: false,
  GROUP_RESERVED: false,
  CONFIRMED: true,
  CANCELLED: false,
  CHECKED_IN: true,
  DISPUTED: false,
} satisfies Record<RegistrationStatus, boolean>;

/** Evaluate the scalar registration filters used by these service fakes. */
export function matchesRegistrationWhere(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value && typeof value === 'object' && 'in' in value) {
      return (value.in as unknown[]).includes(row[key]);
    }
    return row[key] === value;
  });
}
