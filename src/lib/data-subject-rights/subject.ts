/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';

import { phoneMatchClauses } from './phone-lookup';
import { emailMatchWhere } from './email-lookup';

import {
  anonymizeEmail,
  isAnonymizedEmail,
  isValidSubjectEmail,
  normalizeSubjectEmail,
  subjectEmailLookupValues,
  volunteerErasedAlias,
} from './alias';

export {
  anonymizeEmail,
  isAnonymizedEmail,
  isValidSubjectEmail,
  legacyAnonymizeEmail,
  legacyErasureHash,
  normalizeSubjectEmail,
  parseErasedAlias,
  subjectEmailLookupValues,
  subjectErasureHash,
  volunteerErasedAlias,
} from './alias';

export const REDACTED_NAME = 'Redacted';

/** PII-free replacement for volunteer benefit free-text snapshots. */
export const REDACTED_VOLUNTEER_GRANT_TEXT = '[redacted]';

/**
 * Fixed refusal when any matched volunteer profile has waiver evidence.
 * This blocks a false COMPLETED erasure. It does not set a retention period.
 */
export const VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR =
  'Volunteer waiver acceptance requires manual review before erasure';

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
 * grow with the number of live profiles). Indexed discovery runs outside
 * this budget. The write batch is one Serializable transaction with a 60s
 * timeout and a 10s maxWait. A timeout rolls that batch back.
 */
export const ERASE_DATA_SUBJECT_TX_TIMEOUT_MS = 60_000;

export const ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS = 10_000;

export type RegistrationPiiSnapshot = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  organization: string | null;
  jobTitle: string | null;
  xHandle: string | null;
  linkedinUrl: string | null;
  avatarUrl: string | null;
  emailVerifyTokenHash: string | null;
  phoneVerifyCodeHash: string | null;
  transferTokenHash?: string | null;
  emailVerifyExpiresAt?: Date | null;
  phoneVerifyExpiresAt?: Date | null;
  transferTokenExpiresAt?: Date | null;
};

/** Compare every field in the write payload, including nullable fields and lists. */
export function erasureDataChanges(row: object, data: object): boolean {
  return Object.entries(data).some(([field, next]) => {
    const value = (row as Record<string, unknown>)[field];
    return JSON.stringify(value) !== JSON.stringify(next);
  });
}

/** True when registration PII already matches the erasure shape (idempotent). */
export function isRegistrationErased(reg: RegistrationPiiSnapshot): boolean {
  return !erasureDataChanges({
    // Historical narrow snapshots omit expiry fields; full database rows include them.
    emailVerifyExpiresAt: null, phoneVerifyExpiresAt: null, transferTokenExpiresAt: null,
    transferTokenHash: null, ...reg,
  }, registrationErasureUpdate(reg.email));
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
    organization: null,
    jobTitle: null,
    xHandle: null,
    linkedinUrl: null,
    avatarUrl: null,
    emailVerifyTokenHash: null,
    emailVerifyExpiresAt: null,
    phoneVerifyCodeHash: null,
    phoneVerifyExpiresAt: null,
    transferTokenHash: null,
    transferTokenExpiresAt: null,
  };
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
  return !erasureDataChanges(profile, volunteerProfileErasureUpdate(profile.email, { id: '', email: profile.email }));
}

export function isVolunteerGrantTextRedacted(grant: {
  labelSnapshot: string;
  conditionsSnapshot: string;
}): boolean {
  return !erasureDataChanges(grant, volunteerGrantErasureUpdate());
}

export function volunteerGrantErasureUpdate() {
  return {
    labelSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
    conditionsSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
  };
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
  coverageUpdated: number;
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

/** Verified Clerk ids from the identity provider only. Unconfigured yields none; a failed lookup throws. */
export async function verifiedClerkIdsForSubject(email: string): Promise<string[]> {
  const normalized = normalizeSubjectEmail(email);
  if (!isValidSubjectEmail(normalized) || isAnonymizedEmail(normalized)) return [];
  const { getIdentityProvider } = await import('@/lib/identity/provider');
  const provider = getIdentityProvider();
  if (!provider.isConfigured()) return [];
  const ids = await provider.findUserIdsWithVerifiedEmail(normalized);
  if (!Array.isArray(ids)) {
    throw new Error(
      'identity provider did not return a Clerk id list; refusing to erase or export',
    );
  }
  return [
    ...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0)),
  ];
}

async function findSubjectRegistrations(
  db: DataSubjectDb,
  subjectEmail: string,
  clerkIds?: readonly string[],
  phones: readonly string[] = [],
) {
  const verified = clerkIds ?? (await verifiedClerkIdsForSubject(subjectEmail));
  const emails = subjectEmailLookupValues(subjectEmail);
  const where = await emailMatchWhere(
    db,
    'Registration',
    ['email'],
    emails,
    [...(verified.length > 0 ? [{ clerkUserId: { in: [...verified] } }] : []), ...await phoneMatchClauses(db, 'Registration', phones)],
  );
  const registrations = where
    ? await db.registration.findMany({
        where: where as Prisma.RegistrationWhereInput,
        include: registrationInclude(),
      })
    : [];
  return { registrations, clerkIds: [...verified] };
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
  writeErasureGroups,
};

/** Aggregate only committed write passes, excluding serialization retries. */
export function mergeErasureResults(total: EraseDataSubjectResult | undefined, result: EraseDataSubjectResult): EraseDataSubjectResult {
  if (!total) return result;
  total.alreadyErased = total.alreadyErased && result.alreadyErased;
  for (const key of [
    'registrationsUpdated', 'scholarshipApplicationsUpdated', 'virtualRegistrationsUpdated',
    'ticketOrdersUpdated', 'groupSeatsUpdated', 'cfpSubmissionsUpdated', 'speakerCommsUpdated',
    'volunteerProfilesUpdated', 'volunteerBenefitGrantsUpdated', 'coverageUpdated',
  ] as const) total[key] += result[key];
  return total;
}

export class ErasureClaimRetiredError extends Error {
  constructor() { super('Erasure claim was retired; this run stopped before writing.'); }
}

/** Serializable read/write conflict protection fences a retired worker by request id. */
export async function assertErasureClaim(tx: DataSubjectDb, requestId: string, ledgerKey: string): Promise<void> {
  const [claim] = await tx.dataSubjectRequest.findMany({ where: { id: { in: [requestId] } } });
  if (claim?.status !== 'PROCESSING' || claim.activeErasureKey !== ledgerKey) {
    throw new ErasureClaimRetiredError();
  }
}

/** Called only after post-commit discovery finds no remaining subject data. */
export async function completeVerifiedErasure(db: DataSubjectTransactionalDb, requestId: string, ledgerKey: string, notes: string): Promise<void> {
  await runErasureTransaction(db, async (tx) => {
    await assertErasureClaim(tx, requestId, ledgerKey);
    await tx.dataSubjectRequest.update({
      where: { id: requestId },
      data: { status: 'COMPLETED', activeErasureKey: null, completedAt: new Date(), notes },
    });
    await tx.auditLog.create({
      data: {
        actorType: 'SYSTEM', actorId: 'data-subject-erasure',
        action: 'data_subject.erasure_verified', entityType: 'DataSubjectRequest', entityId: requestId,
        diff: { supersedesAnyPriorAction: 'data_subject.watchdog_failed', to: 'COMPLETED', reason: 'Post-commit verification found no remaining data.' },
      },
    });
  });
}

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
