/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #2001: literal email matching.
 *
 * Prisma compiles `{ equals, mode: 'insensitive' }` to an unescaped ILIKE, so
 * `_` and `%` in an email act as wildcards. This compares the stored email,
 * lowercased and trimmed of exactly the spaces, tabs and line breaks
 * JavaScript's trim removes (normalizedEmailSql), with normalized inputs using
 * `=`, with the emails bound as one text[] parameter. Table names come only
 * from the allowlist.
 */

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { normalizeEmail } from '@/lib/people/normalize';
import { normalizedEmailSql } from '@/lib/people/normalized-email-sql';

const EMAIL_MATCH_TABLES = {
  Registration: Prisma.raw('"Registration"'),
  CfpSubmission: Prisma.raw('"CfpSubmission"'),
} as const;

export type EmailMatchTable = keyof typeof EMAIL_MATCH_TABLES;

/** The root client or an interactive transaction client. */
export type EmailMatchClient = Pick<Prisma.TransactionClient, '$queryRaw'>;

export function emailMatchIdsQuery(
  table: EmailMatchTable,
  eventId: string,
  normalizedEmails: string[],
): Prisma.Sql {
  if (!Object.hasOwn(EMAIL_MATCH_TABLES, table)) {
    throw new Error('Unsupported email match table');
  }
  return Prisma.sql`SELECT "id" FROM ${EMAIL_MATCH_TABLES[table]} WHERE "eventId" = ${eventId} AND ${normalizedEmailSql()} = ANY(${normalizedEmails}::text[])`;
}

/** Ids of rows for one event whose stored email equals any given email. */
export async function findIdsByEmail(
  table: EmailMatchTable,
  eventId: string,
  emails: ReadonlyArray<string | null | undefined>,
  db: EmailMatchClient = prisma,
): Promise<string[]> {
  const normalized = [
    ...new Set(
      emails.map(normalizeEmail).filter((email): email is string => Boolean(email)),
    ),
  ];
  if (normalized.length === 0) return [];
  const rows = await db.$queryRaw<Array<{ id: string }>>(
    emailMatchIdsQuery(table, eventId, normalized),
  );
  return rows.map((row) => row.id);
}
