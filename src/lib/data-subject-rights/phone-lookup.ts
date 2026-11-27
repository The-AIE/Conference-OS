/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from '@prisma/client';

/** Canonical international digits shared by lookup and token redaction. */
export function phoneDigits(value: string): string {
  return value.replace(/[^0-9]/g, '').replace(/^(?:00)+/, '');
}

/** Require at least seven digits; punctuation must never satisfy the minimum. */
export function subjectPhoneDigits(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const digits = phoneDigits(value);
  return digits.length >= 7 ? digits : null;
}

/** Arrays accept input formats; sets contain canonical digits from the coverage context. */
export function phoneValueMatches(value: unknown, phones: readonly string[] | ReadonlySet<string>): boolean {
  const digits = typeof value === 'string' ? phoneDigits(value) : '';
  return digits.length > 0 && (Array.isArray(phones)
    ? phones.some((phone) => subjectPhoneDigits(phone) === digits)
    : (phones as ReadonlySet<string>).has(digits));
}

export const PHONE_COLUMNS = {
  BroadcastRecipient: ['phone'], CommPreference: ['phone'], VolunteerSignup: ['phone'],
  Sponsor: ['contactPhone'], Vendor: ['contactPhone'], CrmContact: ['phone'],
  VolunteerProfile: ['phone'], Registration: ['phone'], ScholarshipApplication: ['phone'],
} as const;
export type PhoneLookupTable = keyof typeof PHONE_COLUMNS;

/** Outside-transaction discovery; expression matches the additive phone indexes. */
export async function findIdsByPhone(
  db: object, table: PhoneLookupTable, column: string, phones: readonly string[],
): Promise<string[] | null> {
  if (!Object.hasOwn(PHONE_COLUMNS, table) || !(PHONE_COLUMNS[table] as readonly string[]).includes(column)) {
    throw new Error(`unsupported phone column ${table}.${column}`);
  }
  const digits = [...new Set(phones.map(subjectPhoneDigits).filter((value): value is string => value !== null))];
  // Expand query values, not the indexed expression: both + and 00 storage forms.
  const values = digits.flatMap((value) => [value, `00${value}`]);
  if (values.length === 0) return [];
  const raw = (db as { $queryRaw?: (query: Prisma.Sql) => Promise<unknown> }).$queryRaw;
  if (!raw) return null; // Delegate-only unit doubles; real Prisma clients use SQL.
  const rows = await raw.call(db, Prisma.sql`SELECT "id" FROM ${Prisma.raw(`"${table}"`)} WHERE regexp_replace(${Prisma.raw(`"${column}"`)}, '[^0-9]', '', 'g') = ANY(${values}::text[])`);
  if (!Array.isArray(rows) || rows.some((row) => typeof row?.id !== 'string' || !row.id)) {
    throw new Error(`${table} phone lookup returned invalid ids`);
  }
  return rows.map((row) => row.id);
}


/** Combine with existing email/Clerk predicates during read-only discovery. */
export async function phoneMatchClauses(db: object, table: PhoneLookupTable, phones: readonly string[]) {
  const column = PHONE_COLUMNS[table]?.[0];
  const ids = await findIdsByPhone(db, table, column, phones);
  if (ids === null) return phones.filter((phone) => subjectPhoneDigits(phone) !== null).map((phone) => ({ [column]: { equals: phone } }));
  return ids.length ? [{ id: { in: ids } }] : [];
}
