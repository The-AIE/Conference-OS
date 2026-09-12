/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #2001: the stored-side twin of normalizeEmail, shared by every literal email
 * match (people/email-match.ts and identity/verified-email-match.ts).
 *
 * `lower(btrim(<column>, $chars::text))` trims exactly EMAIL_TRIM_CHARACTERS,
 * the characters JavaScript's trim removes. Plain `btrim(x)` strips only
 * ordinary spaces, so a stored "\tJane@Example.com\r\n" would never match.
 * The characters are bound as one parameter; the column comes from a fixed
 * allowlist, never from input.
 */

import { Prisma } from '@prisma/client';
import { EMAIL_TRIM_CHARACTERS } from '@/lib/people/normalize';

const EMAIL_COLUMNS = {
  email: Prisma.raw('"email"'),
  // #2001 PR 2: SpeakerApplicant stores its address in emailNorm.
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
