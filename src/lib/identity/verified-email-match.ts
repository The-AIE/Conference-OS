/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { normalizeVerifiedEmails } from "@/lib/identity/verified-emails";
import { normalizedEmailSql } from "@/lib/people/normalized-email-sql";

/**
 * Literal verified-email matching (#2001).
 *
 * Prisma's case-insensitive `equals` filter compiles to `email ILIKE $n` with
 * the value unescaped, so `_` and `%` in an address act as wildcards: verifying
 * `ada_smith@example.com` would match a row stored as `ada.smith@example.com`.
 * Never use that filter for identity matching. Every verified-email match goes
 * through this helper instead:
 *
 * - `lower(btrim("email", $trim)) = ANY($emails::text[])` is a literal
 *   comparison that is case-insensitive and ignores the spaces, tabs and line
 *   breaks around the stored value: exactly the characters JavaScript's trim
 *   removes, bound as a parameter (normalizedEmailSql), so both sides agree;
 * - the normalized emails are bound as ONE array parameter, never interpolated;
 * - the table identifier comes from a fixed whitelist, never from input.
 *
 * Callers then read and write by `id IN (...)` with their own ownership guards.
 */

const EMAIL_MATCH_TABLES = {
  registration: Prisma.sql`"Registration"`,
  cfpSubmission: Prisma.sql`"CfpSubmission"`,
} as const;

export type VerifiedEmailMatchTable = keyof typeof EMAIL_MATCH_TABLES;

/**
 * SQL selecting the ids of rows whose stored email literally equals one of
 * `emails`. Expects already-normalized (trimmed, lowercased) addresses.
 */
export function verifiedEmailMatchIdsSql(
  table: VerifiedEmailMatchTable,
  emails: readonly string[],
): Prisma.Sql {
  return Prisma.sql`SELECT "id" FROM ${EMAIL_MATCH_TABLES[table]} WHERE ${normalizedEmailSql()} = ANY(${[...emails]}::text[])`;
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
