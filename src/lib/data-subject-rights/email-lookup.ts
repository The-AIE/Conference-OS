/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Prisma } from '@prisma/client';
import { normalizeSubjectEmail } from './email-identity';

/**
 * Index-served email discovery. `lower(column) = ANY($1)` matches
 * `CREATE INDEX ... (lower(column))`. Identifiers come from this allowlist.
 * A client without `$queryRaw` returns null so unit mocks keep their findMany.
 */
export const EMAIL_COLUMNS = {
  AffiliateOrganization: ['contactEmail'], AttendeeConsent: ['attendeeEmail'], BroadcastRecipient: ['email'], BugReport: ['reporterEmail'], CeProgramRole: ['email'], CfpReviewer: ['email'],
  CfpSubmission: ['email'], CommPreference: ['email'], CrmContact: ['email'], DataSubjectRequest: ['subjectEmail'], EulaAcceptance: ['acceptedByEmail'], EventMember: ['email'],
  CommunityPartnerOrganizer: ['email'],
  GroupOrder: ['purchaserEmail'], GroupSeat: ['inviteEmail'], Invitee: ['email'], Lead: ['email'], MediaPartnerApplication: ['contactEmail'], MediaRegistration: ['email'],
  NewsletterSubscriber: ['email'], OrgPartnerContact: ['email'], PartnerOnboardingInvite: ['email'], PushSubscription: ['email'], Registration: ['email'], ScholarshipApplication: ['email'],
  SessionSignup: ['email'], SpeakerApplicant: ['emailNorm'], SpeakerComm: ['recipientEmail'], Sponsor: ['contactEmail'], SponsorCompTicket: ['claimedByEmail', 'assigneeEmail'], SupportCase: ['fromEmail'],
  SupportCaseParticipant: ['email'], SupportChat: ['visitorEmail'], TicketOrder: ['purchaserEmail', 'billingEmail'], Vendor: ['contactEmail'], VirtualRegistration: ['email'],
  VolunteerProfile: ['email', 'emailNormalized'], VolunteerSignup: ['email'],
} as const;

export type EmailLookupTable = keyof typeof EMAIL_COLUMNS;

type RawClient = {
  $queryRaw?: (query: Prisma.Sql) => Promise<unknown>;
};

function rawClient(db: object): RawClient {
  return db as RawClient;
}

function columnSql(table: EmailLookupTable, column: string): Prisma.Sql {
  const columns = EMAIL_COLUMNS[table] as readonly string[];
  if (!columns.includes(column)) {
    throw new Error(`unsupported email column ${table}.${column}`);
  }
  return Prisma.raw(`"${column}"`);
}

function tableSql(table: EmailLookupTable): Prisma.Sql {
  if (!Object.hasOwn(EMAIL_COLUMNS, table)) {
    throw new Error(`unsupported email table ${table}`);
  }
  return Prisma.raw(`"${table}"`);
}

function normalizedValues(emails: readonly string[]): string[] {
  return [...new Set(emails.map(normalizeSubjectEmail).filter((email) => email.length > 0))];
}

/** `lower("column") = ANY($1::text[])` for an allowlisted table and column. */
export function lowerEmailIdsSql(
  table: EmailLookupTable, column: string, emails: readonly string[],
): Prisma.Sql {
  return Prisma.sql`SELECT "id" FROM ${tableSql(table)} WHERE lower(${columnSql(table, column)}) = ANY(${[...emails]}::text[])`;
}

/** Exclusive upper bound so `lower(col) >= prefix AND lower(col) < end` is a left-anchored range. */
export function emailPrefixUpperBound(prefix: string): string {
  const chars = [...prefix];
  const last = chars.pop();
  if (!last) throw new Error('empty email prefix');
  const code = last.codePointAt(0);
  if (code === undefined || code >= 0x10ffff) throw new Error('email prefix has no upper bound');
  chars.push(String.fromCodePoint(code + 1));
  return chars.join('');
}

export function lowerEmailPrefixIdsSql(
  table: EmailLookupTable, column: string, prefix: string,
): Prisma.Sql {
  return Prisma.sql`SELECT "id" FROM ${tableSql(table)} WHERE lower(${columnSql(table, column)}) COLLATE "C" >= ${prefix} AND lower(${columnSql(table, column)}) COLLATE "C" < ${emailPrefixUpperBound(prefix)}`;
}

async function readIds(db: object, query: Prisma.Sql, label: string): Promise<string[]> {
  const raw = rawClient(db).$queryRaw;
  if (typeof raw !== 'function') return [];
  const rows = await raw.call(db, query);
  if (!Array.isArray(rows)) throw new Error(`${label} email lookup did not return a list`);
  return rows.map((row) => {
    if (!row || typeof row.id !== 'string' || row.id.length === 0) {
      throw new Error(`${label} email lookup returned a row with no id`);
    }
    return row.id;
  });
}

/**
 * Ids whose stored email lowercases to one of `emails`. Null when the client
 * has no `$queryRaw` (unit mocks). Empty input does not query.
 */
export async function findIdsByLowerEmail(
  db: object, table: EmailLookupTable, column: string, emails: readonly string[],
): Promise<string[] | null> {
  if (typeof rawClient(db).$queryRaw !== 'function') return null;
  const values = normalizedValues(emails);
  if (values.length === 0) return [];
  return readIds(db, lowerEmailIdsSql(table, column, values), `${table}.${column}`);
}

export async function findIdsByLowerPrefix(
  db: object, table: EmailLookupTable, column: string, prefixes: readonly string[],
): Promise<string[] | null> {
  if (typeof rawClient(db).$queryRaw !== 'function') return null;
  const results: string[][] = [];
  for (const prefix of prefixes.filter((prefix) => prefix.length > 0)) {
    results.push(await readIds(db, lowerEmailPrefixIdsSql(table, column, prefix.toLowerCase()), `${table}.${column}`));
  }
  return [...new Set(results.flat())];
}

/** OR of raw id matches, or insensitive equals when the client cannot run raw SQL. */
export async function emailMatchWhere(
  db: object, table: EmailLookupTable, columns: readonly string[], emails: readonly string[], extra: readonly Record<string, unknown>[] = [],
): Promise<Record<string, unknown> | null> {
  const or: Record<string, unknown>[] = [...extra];
  const first = await findIdsByLowerEmail(db, table, columns[0] ?? 'email', emails);
  if (first === null) {
    for (const column of columns) {
      for (const email of emails) or.push({ [column]: { equals: email, mode: 'insensitive' } });
    }
  } else {
    const ids = new Set(first);
    for (const column of columns.slice(1)) {
      for (const id of (await findIdsByLowerEmail(db, table, column, emails)) ?? []) ids.add(id);
    }
    if (ids.size > 0) or.push({ id: { in: [...ids] } });
  }
  return or.length === 0 ? null : { OR: or };
}

export const ERASURE_PROCESS_ACTION = 'data_subject.erasure';
export const EXPORT_PROCESS_ACTION = 'data_subject.export';
export const WATCHDOG_PROCESS_ACTION = 'data_subject.watchdog_failed';

export const DATA_SUBJECT_PROCESS_ACTIONS = [
  ERASURE_PROCESS_ACTION, EXPORT_PROCESS_ACTION, WATCHDOG_PROCESS_ACTION, 'data_subject.erasure_verified',
] as const;

const RECEIPT_PREFIXES = ['', 'b', 'f', 'n', 'r', 't', ...Array.from({ length: 32 }, (_, code) => `u${code.toString(16).padStart(4, '0')}`)];
// Fixed literals let generic plans prove the partial-index predicates.
const RECEIPT_PREDICATES = Object.fromEntries(['action', 'name'].map(column => [column,
  Prisma.raw(`"${column}" IN (${DATA_SUBJECT_PROCESS_ACTIONS.map(value => `'${value}'`).join(', ')})`),
]));

/** GIN candidate search across legacy receipt fields; exact token ownership is rechecked. */
export async function findReceiptIds(
  db: object, table: 'AuditLog' | 'DomainEvent', email: string,
): Promise<string[]> {
  if (table !== 'AuditLog' && table !== 'DomainEvent') throw new Error('Unsupported receipt table');
  if (!/[\p{L}\p{N}]/u.test(email)) throw new Error('Receipt email must contain a letter or digit');
  if (typeof rawClient(db).$queryRaw !== 'function') throw new Error('Receipt discovery requires indexed SQL lookup');
  const fields = table === 'AuditLog'
    ? `coalesce("diff"::text, '') || ' ' || "entityId" || ' ' || "entityType" || ' ' || coalesce("ip", '')`
    : `"payload"::text || ' ' || coalesce("eventId", '')`;
  const action = table === 'AuditLog' ? 'action' : 'name';
  // Fixed literals let generic plans prove the partial-index predicate. Never interpolate input here.
  const receiptPredicate = RECEIPT_PREDICATES[action]!;
  // Split JSON control escapes before filtering long tokens: u0001 + a valid
  // 250-byte local part would otherwise exceed the cap. Keep the literal stream
  // too, since an escape-looking prefix can itself be part of the mailbox.
  // Both streams have locale-independent ASCII tokens of at most 254 bytes.
  const folded = `lower((${fields}) COLLATE "C")`;
  const separated = String.raw`regexp_replace(${folded}, '\\(?:[bfnrt]|u00[01][0-9a-f])', ' ', 'g')`;
  const bounded = (value: string) => `regexp_split_to_array(regexp_replace(${value}, '[a-z0-9]{255,}', ' ', 'g'), '[^a-z0-9]+')`;
  const expression = Prisma.raw(`(${bounded(folded)} || ${bounded(separated)})`);
  // Unicode-only mailboxes have no ASCII token. Scan only process receipts and
  // let the same exact ownership check decide; never silently return no rows.
  if (!/[a-z0-9]/i.test(email)) {
    return readIds(db, Prisma.sql`SELECT "id" FROM ${Prisma.raw(`"${table}"`)} WHERE ${receiptPredicate}`, table);
  }
  // JSON serialization can join a preceding control escape to the first email
  // token ("\\nada" -> "nada"). Accept those prefixes as candidates too; the
  // remaining tokens and the final whole-email check still enforce ownership.
  return readIds(db, Prisma.sql`
    WITH needle AS (SELECT array_remove(regexp_split_to_array(lower(${email}::text COLLATE "C"), '[^a-z0-9]+'), '') AS tokens)
    SELECT "id" FROM ${Prisma.raw(`"${table}"`)}, needle
    WHERE ${receiptPredicate}
      AND ${expression} @> tokens[2:]
      AND ${expression} && ARRAY(SELECT prefix || tokens[1] FROM unnest(${RECEIPT_PREFIXES}::text[]) AS prefix)
  `, table);
}
