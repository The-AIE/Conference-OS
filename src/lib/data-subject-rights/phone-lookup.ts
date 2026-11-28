/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from '@prisma/client';

/** Normalized digits shared by lookup and token redaction, before NANP expansion. */
export function phoneDigits(value: string): string {
  return value.replace(/^[ \t\n\r\f\v]*%2b/i, '').replace(/[^0-9]/g, '').replace(/^(?:00)+/, '');
}

/** Subject-side variants: only an explicit +1 authorizes dropping the country code. */
export function phoneDigitVariants(value: string): string[] {
  const digits = phoneDigits(value);
  if (digits.length === 10) return [digits, `1${digits}`];
  const national = digits.slice(1);
  if (digits.length === 11 && /^(?:\+1|%2b1)/i.test(value.trimStart()) &&
      national.length >= 7 && phoneDigits(national) === national) return [digits, national];
  return [digits];
}

/** Require at least seven digits; punctuation must never satisfy the minimum. */
export function subjectPhoneDigits(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const digits = phoneDigits(value);
  return digits.length >= 7 ? digits : null;
}

/** Expand subject values, never the stored value: NANP equivalence is directional. */
export function phoneValueMatches(value: unknown, phones: readonly string[] | ReadonlySet<string>): boolean {
  const digits = typeof value === 'string' ? phoneDigits(value) : '';
  return digits.length > 0 && [...phones].some(phone =>
    subjectPhoneDigits(phone) !== null && phoneDigitVariants(phone).includes(digits));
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
  const digits = [...new Set(phones.filter(phone => subjectPhoneDigits(phone) !== null).flatMap(phoneDigitVariants))];
  // Expand query values, not the indexed expression: NANP variants and 00 prefixes.
  const values = digits.flatMap((value) => [value, `00${value}`]);
  if (values.length === 0) return [];
  const raw = (db as { $queryRaw?: (query: Prisma.Sql) => Promise<unknown> }).$queryRaw;
  if (!raw) return null; // Delegate-only unit doubles; real Prisma clients use SQL.
  // Preserve the existing digits index for both ordinary forms and malformed
  // repeated 00 prefixes. The bounded range contains every 0000... value;
  // the canonical equality excludes unrelated numbers inside that range.
  // Encoded plus contributes a literal 2 to the existing digits index. Require
  // its actual prefix too, so an unrelated number beginning with 2 cannot match.
  const encodedValues = values.map((value) => `2${value}`);
  const columnName = Prisma.raw(`"${column}"`);
  const stored = Prisma.raw(`regexp_replace("${column}", '[^0-9]', '', 'g')`);
  const rows = await raw.call(db, Prisma.sql`SELECT "id" FROM ${Prisma.raw(`"${table}"`)} WHERE ${stored} = ANY(${values}::text[])
    AND ${columnName} !~ '^[ \t\n\r\f\v]*%2[bB]'
    OR (${stored} >= '0000' AND ${stored} < '0001' AND regexp_replace(${stored}, '^(00)+', '') = ANY(${digits}::text[]))
    OR ((${stored} = ANY(${encodedValues}::text[])
      OR (${stored} >= '20000' AND ${stored} < '20001' AND regexp_replace(${stored}, '^2(00)+', '') = ANY(${digits}::text[])))
      AND ${columnName} ~ '^[ \t\n\r\f\v]*%2[bB]')`);
  if (!Array.isArray(rows) || rows.some((row) => typeof row?.id !== 'string' || !row.id)) {
    throw new Error(`${table} phone lookup returned invalid ids`);
  }
  return rows.map((row) => row.id);
}
