/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';

export const REDACTED_NAME = 'Redacted';

/** PII-free replacement for volunteer benefit free-text snapshots. */
export const REDACTED_VOLUNTEER_GRANT_TEXT = '[redacted]';

/**
 * Fixed refusal when any matched volunteer profile has waiver evidence.
 * This blocks a false COMPLETED erasure. It does not set a retention period.
 */
export const VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR =
  'Volunteer waiver acceptance requires manual review before erasure';

const ERASED_EMAIL_DOMAIN = 'erased.invalid';

/** Same attempt budget as `withSerializableRetry` (one try plus two retries). */
const ERASE_SERIALIZABLE_ATTEMPTS = 3;

export class VolunteerWaiverErasureManualReviewError extends Error {
  readonly code = 'VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW' as const;

  constructor() {
    super(VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR);
    this.name = 'VolunteerWaiverErasureManualReviewError';
  }
}

export type DataSubjectRequestType = 'EXPORT' | 'ERASURE';

export type DataSubjectRequestStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED';

/**
 * Delegate surface used inside export/erase. Intentionally omits
 * `$transaction`: Prisma's interactive `TransactionClient` is the same
 * model delegates without `$transaction` / `$connect` / `$extends`, so
 * `tx` is a structural match for this Pick (verified against
 * `Prisma.TransactionClient`, not assumed).
 */
export type DataSubjectDb = Pick<
  PrismaClient,
  | 'registration'
  | 'registrationAnswer'
  | 'scholarshipApplication'
  | 'virtualRegistration'
  | 'ticketOrder'
  | 'groupSeat'
  | 'cfpSubmission'
  | 'speakerComm'
  | 'volunteerProfile'
  | 'volunteerBenefitGrant'
  | 'volunteerWaiverAcceptance'
  | 'dataSubjectRequest'
  | 'auditLog'
>;

/**
 * Outer client for `eraseDataSubject`. `$transaction` lives only here so
 * the inner `tx` remains assignable to `DataSubjectDb`.
 */
export type DataSubjectTransactionalDb = DataSubjectDb &
  Pick<PrismaClient, '$transaction'>;

/**
 * Interactive-transaction budget for one subject's erasure.
 *
 * Prisma's default interactive-transaction `timeout` is 5s. Erasure used to
 * issue one write per row for registrations, registration answers,
 * scholarship applications, virtual registrations, ticket orders, group
 * seats, CFP submissions, speaker comms, volunteer profiles, and volunteer
 * benefit grants. An earlier comment called that "seven" loops; that count
 * left out volunteer profiles and grants. Those writes are now one
 * `updateMany` per distinct erasure payload, except volunteer profiles,
 * which stay one `update` per profile because `volunteerProfileErasureUpdate`
 * derives the alias from `profile.id` (known limit: profile writes still
 * grow with the number of live profiles). Serializable isolation, this 30s
 * timeout, and the 10s maxWait are unchanged. Revisit (and escalate to the
 * #1608 1b step-machine) if distinct payload groups, or the volunteer
 * profile count, still exceed the budget.
 */
export const ERASE_DATA_SUBJECT_TX_TIMEOUT_MS = 30_000;

export const ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS = 10_000;

export function normalizeSubjectEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidSubjectEmail(email: string): boolean {
  const normalized = normalizeSubjectEmail(email);
  // Practical DSAR gate — not a full RFC parser.
  return Buffer.byteLength(normalized, 'utf8') <= 254 &&
    Buffer.byteLength(normalized.split('@')[0] ?? '', 'utf8') <= 64 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
}

/** Non-reversible anonymized mailbox for an erased subject. */
export function anonymizeEmail(email: string): string {
  const normalized = normalizeSubjectEmail(email);
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 12);
  return `erased+${digest}@${ERASED_EMAIL_DOMAIN}`;
}

export function isAnonymizedEmail(email: string): boolean {
  const normalized = normalizeSubjectEmail(email);
  return (
    normalized.startsWith('erased+') &&
    normalized.endsWith(`@${ERASED_EMAIL_DOMAIN}`)
  );
}

export type RegistrationPiiSnapshot = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  emailVerifyTokenHash: string | null;
  phoneVerifyCodeHash: string | null;
  transferTokenHash?: string | null;
};

/** True when registration PII already matches the erasure shape (idempotent). */
export function isRegistrationErased(reg: RegistrationPiiSnapshot): boolean {
  return (
    reg.firstName === REDACTED_NAME &&
    reg.lastName === REDACTED_NAME &&
    isAnonymizedEmail(reg.email) &&
    reg.phone == null &&
    reg.emailVerifyTokenHash == null &&
    reg.phoneVerifyCodeHash == null &&
    (reg.transferTokenHash == null || reg.transferTokenHash === undefined)
  );
}

/**
 * Prisma update payload for Registration PII. Uses the *current* email as the
 * hash input when still live; if already anonymized, keeps that email.
 */
export function registrationErasureUpdate(
  currentEmail: string
): Prisma.RegistrationUpdateInput {
  const email = isAnonymizedEmail(currentEmail)
    ? normalizeSubjectEmail(currentEmail)
    : anonymizeEmail(currentEmail);
  return {
    firstName: REDACTED_NAME,
    lastName: REDACTED_NAME,
    email,
    phone: null,
    emailVerifyTokenHash: null,
    emailVerifyExpiresAt: null,
    phoneVerifyCodeHash: null,
    phoneVerifyExpiresAt: null,
    transferTokenHash: null,
    transferTokenExpiresAt: null,
  };
}

/** Emails to match when looking up a subject (original + deterministic erased). */
export function subjectEmailLookupValues(subjectEmail: string): string[] {
  const email = normalizeSubjectEmail(subjectEmail);
  const erased = anonymizeEmail(email);
  return email === erased ? [email] : [email, erased];
}

export type VolunteerProfilePiiSnapshot = {
  name: string;
  email: string;
  emailNormalized: string;
  phone: string | null;
  interests: readonly string[];
  availability: string;
  skills: string;
  otherHelp: string;
  internalNotes: string;
  status: string;
  statusUpdatedAt: Date | null;
  statusUpdatedById: string | null;
};

/** True when a volunteer profile already matches the in-place erasure shape. */
export function isVolunteerProfileErased(
  profile: VolunteerProfilePiiSnapshot
): boolean {
  const email = normalizeSubjectEmail(profile.email);
  return (
    profile.name === REDACTED_NAME &&
    isAnonymizedEmail(email) &&
    normalizeSubjectEmail(profile.emailNormalized) === email &&
    profile.phone == null &&
    profile.interests.length === 0 &&
    profile.availability === '' &&
    profile.skills === '' &&
    profile.otherHelp === '' &&
    profile.internalNotes === '' &&
    profile.status === 'WITHDRAWN' &&
    profile.statusUpdatedAt == null &&
    profile.statusUpdatedById == null
  );
}

export function isVolunteerGrantTextRedacted(grant: {
  labelSnapshot: string;
  conditionsSnapshot: string;
}): boolean {
  return (
    grant.labelSnapshot === REDACTED_VOLUNTEER_GRANT_TEXT &&
    grant.conditionsSnapshot === REDACTED_VOLUNTEER_GRANT_TEXT
  );
}

const VOLUNTEER_ALIAS_SUFFIX_LENGTH = 16;

const LEGACY_ERASED_ALIAS = /^erased\+([0-9a-f]{12})@erased\.invalid$/;

const DERIVED_ERASED_ALIAS =
  /^erased\+([0-9a-f]{12})\.([0-9a-f]{16})@erased\.invalid$/;

/**
 * The 12-hex subject prefix embedded in `anonymizeEmail`. Reading it back
 * from that function keeps the volunteer alias on the same digest.
 */
function subjectErasureHash(email: string): string {
  const canonical = anonymizeEmail(email);
  const match = LEGACY_ERASED_ALIAS.exec(canonical);
  if (!match?.[1]) {
    throw new Error('anonymizeEmail did not return the canonical erased mailbox');
  }
  return match[1];
}

function parseErasedAlias(
  email: string
): { kind: 'legacy' | 'derived'; hash: string } | null {
  const normalized = normalizeSubjectEmail(email);
  const derived = DERIVED_ERASED_ALIAS.exec(normalized);
  if (derived?.[1]) return { kind: 'derived', hash: derived[1] };
  const legacy = LEGACY_ERASED_ALIAS.exec(normalized);
  if (legacy?.[1]) return { kind: 'legacy', hash: legacy[1] };
  return null;
}

/**
 * Volunteer-only erased mailbox. The subject prefix matches the canonical
 * `anonymizeEmail` digest; the suffix is a hash of this profile id so two
 * profiles for one person at one event do not share `(eventId, emailNormalized)`.
 * `anonymizeEmail` itself is unchanged.
 */
export function volunteerErasedAlias(subjectEmail: string, profileId: string): string {
  const hash = subjectErasureHash(subjectEmail);
  const suffix = createHash('sha256')
    .update(`volunteer-profile:${profileId}`)
    .digest('hex')
    .slice(0, VOLUNTEER_ALIAS_SUFFIX_LENGTH);
  return `erased+${hash}.${suffix}@${ERASED_EMAIL_DOMAIN}`;
}

/**
 * Both email columns become one deterministic erased mailbox. A live row
 * gets a per-profile alias. A row that is already anonymized keeps that
 * mailbox, lowercased, including a legacy canonical alias.
 */
export function volunteerProfileErasureUpdate(
  subjectEmail: string,
  profile: { id: string; email: string }
): Prisma.VolunteerProfileUpdateInput {
  const email = isAnonymizedEmail(profile.email)
    ? normalizeSubjectEmail(profile.email)
    : volunteerErasedAlias(subjectEmail, profile.id);
  return {
    name: REDACTED_NAME,
    email,
    emailNormalized: email,
    phone: null,
    interests: [],
    availability: '',
    skills: '',
    otherHelp: '',
    internalNotes: '',
    status: 'WITHDRAWN',
    statusUpdatedAt: null,
    statusUpdatedById: null,
  };
}

function isSerializationConflict(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2034'
  );
}

export type EraseDataSubjectResult = {
  requestId: string;
  status: 'COMPLETED';
  alreadyErased: boolean;
  registrationsUpdated: number;
  scholarshipApplicationsUpdated: number;
  virtualRegistrationsUpdated: number;
  ticketOrdersUpdated: number;
  groupSeatsUpdated: number;
  cfpSubmissionsUpdated: number;
  speakerCommsUpdated: number;
  volunteerProfilesUpdated: number;
  volunteerBenefitGrantsUpdated: number;
  anonymizedEmail: string;
};

function registrationInclude() {
  return {
    answers: {
      include: {
        question: {
          select: {
            id: true,
            label: true,
            type: true,
          },
        },
      },
    },
    event: { select: { id: true, name: true, slug: true } },
    ticketType: { select: { id: true, name: true } },
    ticketOrder: {
      select: {
        id: true,
        amountCents: true,
        currency: true,
        paymentStatus: true,
        paymentMethod: true,
        purchaserEmail: true,
        createdAt: true,
      },
    },
    scholarshipApplication: true,
    virtualRegistrations: true,
    groupSeat: true,
  } as const;
}

async function findSubjectRegistrations(
  db: DataSubjectDb,
  subjectEmail: string
) {
  const emails = subjectEmailLookupValues(subjectEmail);
  const byEmail = await db.registration.findMany({
    where: {
      OR: emails.map((email) => ({
        email: { equals: email, mode: 'insensitive' as const },
      })),
    },
    include: registrationInclude(),
  });

  const clerkUserIds = [
    ...new Set(
      byEmail
        .map((r) => r.clerkUserId)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];

  if (clerkUserIds.length === 0) {
    return { registrations: byEmail, clerkUserIds };
  }

  const byClerk = await db.registration.findMany({
    where: {
      clerkUserId: { in: clerkUserIds },
      id: { notIn: byEmail.map((r) => r.id) },
    },
    include: registrationInclude(),
  });

  return {
    registrations: [...byEmail, ...byClerk],
    clerkUserIds,
  };
}

/**
 * Group rows that receive the same erasure payload. The key is the payload
 * itself, so two rows share a write only when every stored field matches.
 * `undefined` and `null` stay distinct: JSON would drop `undefined`.
 */
function erasurePayloadKey(data: object): string {
  return Object.keys(data)
    .sort()
    .map((key) => {
      const value = (data as Record<string, unknown>)[key];
      const encoded =
        value === undefined ? 'u' : value === null ? 'n' : `s:${String(value)}`;
      return `${key}=${encoded}`;
    })
    .join('|');
}

function groupByErasurePayload<Row extends { id: string }, Data extends object>(
  rows: readonly Row[],
  payloadOf: (row: Row) => Data
): Array<{ ids: string[]; data: Data }> {
  const groups = new Map<string, { ids: string[]; data: Data }>();
  for (const row of rows) {
    const data = payloadOf(row);
    const key = erasurePayloadKey(data);
    const existing = groups.get(key);
    if (existing) {
      existing.ids.push(row.id);
    } else {
      groups.set(key, { ids: [row.id], data });
    }
  }
  return [...groups.values()];
}

/** A missing count is not zero rows. Zero would look like a successful no-op. */
function erasureWriteCount(result: { count?: unknown }): number {
  if (typeof result?.count !== 'number' || !Number.isFinite(result.count)) {
    throw new Error('erasure updateMany did not return a row count');
  }
  return result.count;
}

async function writeErasureGroups<Data extends object>(
  updateMany: (args: {
    where: { id: { in: string[] } };
    data: Data;
  }) => Promise<{ count: number }>,
  groups: ReadonlyArray<{ ids: readonly string[]; data: Data }>
): Promise<number> {
  let updated = 0;
  for (const group of groups) {
    if (group.ids.length === 0) continue;
    const result = await updateMany({
      where: { id: { in: [...group.ids] } },
      data: group.data,
    });
    updated += erasureWriteCount(result);
  }
  return updated;
}

export {
  ERASE_SERIALIZABLE_ATTEMPTS,
  erasureWriteCount,
  findSubjectRegistrations,
  groupByErasurePayload,
  isSerializationConflict,
  parseErasedAlias,
  subjectErasureHash,
  writeErasureGroups,
};

/** Serializable retries preserve the caller's fixed discovery snapshot. */
export async function runErasureTransaction<T>(
  db: DataSubjectTransactionalDb, write: (tx: DataSubjectDb) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; attempt <= ERASE_SERIALIZABLE_ATTEMPTS; attempt++) {
    try {
      return await db.$transaction(write, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
        maxWait: ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
      });
    } catch (error) {
      if (!isSerializationConflict(error) || attempt === ERASE_SERIALIZABLE_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt === 1 ? 20 : 40));
    }
  }
  throw new Error('Erasure serialization conflict');
}
