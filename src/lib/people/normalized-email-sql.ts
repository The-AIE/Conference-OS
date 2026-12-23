/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Build the stored-side email normalization shared by people/email-match.ts and
 * identity/verified-email-match.ts. Plain btrim(x) strips only ordinary spaces, so a stored
 * "\tJane@Example.com\r\n" would never match. Bind EMAIL_TRIM_CHARACTERS as one parameter to trim
 * exactly the characters JavaScript trims, and accept column names only from a fixed allowlist.
 */

import { Prisma } from '@prisma/client';
import { EMAIL_TRIM_CHARACTERS } from '@/lib/people/normalize';

const EMAIL_COLUMNS = {
  email: Prisma.raw('"email"'),
  // SpeakerApplicant stores its normalized address in emailNorm.
  emailNorm: Prisma.raw('"emailNorm"'),
} as const;

export type NormalizedEmailColumn = keyof typeof EMAIL_COLUMNS;

/** SQL for the trimmed, lowercased value of a stored email column. */
export function normalizedEmailSql(
  column: NormalizedEmailColumn = 'email',
): Prisma.Sql {
  if (!Object.hasOwn(EMAIL_COLUMNS, column)) {
    throw new Error('Unsupported email column');
  }
  return Prisma.sql`lower(btrim(${EMAIL_COLUMNS[column]}, ${EMAIL_TRIM_CHARACTERS}::text))`;
}
