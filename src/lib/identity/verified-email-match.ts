/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { normalizeVerifiedEmails } from "@/lib/identity/verified-emails";
import {
  normalizedEmailSql,
  type NormalizedEmailColumn,
} from "@/lib/people/normalized-email-sql";

/**
 * Match verified emails with literal normalized SQL equality because case-insensitive Prisma equals
 * uses ILIKE, where percent and underscore become wildcards. Bind one normalized email array, match
 * JavaScript trim semantics, allow only fixed table identifiers, and let callers apply ownership
 * guards to the returned IDs.
 */

/**
 * Table identifier plus the allowlisted column key for normalizedEmailSql.
 * Only keys travel here, never raw column SQL.
 */
const EMAIL_MATCH_TABLES = {
  registration: { table: Prisma.sql`"Registration"`, column: "email" },
  cfpSubmission: { table: Prisma.sql`"CfpSubmission"`, column: "email" },
  // Match speaker applicants through their normalized emailNorm column.
  speakerApplicant: { table: Prisma.sql`"SpeakerApplicant"`, column: "emailNorm" },
  // Users & roles: event team rows for one person (delete).
  eventMember: { table: Prisma.sql`"EventMember"`, column: "email" },
} as const satisfies Record<
  string,
  { table: Prisma.Sql; column: NormalizedEmailColumn }
>;

export type VerifiedEmailMatchTable = keyof typeof EMAIL_MATCH_TABLES;

/**
 * SQL selecting the ids of rows whose stored email literally equals one of
 * `emails`. Expects already-normalized (trimmed, lowercased) addresses.
 */
export function verifiedEmailMatchIdsSql(
  table: VerifiedEmailMatchTable,
  emails: readonly string[],
): Prisma.Sql {
  const source = EMAIL_MATCH_TABLES[table];
  return Prisma.sql`SELECT "id" FROM ${source.table} WHERE ${normalizedEmailSql(source.column)} = ANY(${[...emails]}::text[])`;
}

/**
 * Ids of rows in `table` whose stored email literally matches one of the
 * verified emails (normalized again here). Empty input never queries.
 */
export async function findIdsMatchingVerifiedEmails(
  table: VerifiedEmailMatchTable,
  emails: readonly string[],
): Promise<string[]> {
  const normalized = normalizeVerifiedEmails(emails);
  if (normalized.length === 0) return [];
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(
    verifiedEmailMatchIdsSql(table, normalized),
  );
  return rows.map((row) => row.id);
}
