/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * GDPR/CCPA data-subject rights (#140): export + erase/anonymize.
 *
 * Erasure anonymizes PII in place (no hard deletes) so financial/order
 * referential integrity is preserved. Export is scoped strictly to the
 * subject email and any clerkUserId values found on that subject's rows.
 */

import { Prisma } from '@prisma/client';
import { openRegistrationAnswerValue } from '@/lib/registration-answer-encryption';
import type {
  DataSubjectDb,
  DataSubjectTransactionalDb,
  EraseDataSubjectResult,
  VolunteerProfilePiiSnapshot,
} from './subject';
import {
  ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
  ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
  ERASE_SERIALIZABLE_ATTEMPTS,
  REDACTED_NAME,
  REDACTED_VOLUNTEER_GRANT_TEXT,
  VolunteerWaiverErasureManualReviewError,
  anonymizeEmail,
  erasureWriteCount,
  findSubjectRegistrations,
  groupByErasurePayload,
  isAnonymizedEmail,
  isRegistrationErased,
  isSerializationConflict,
  isValidSubjectEmail,
  isVolunteerGrantTextRedacted,
  isVolunteerProfileErased,
  normalizeSubjectEmail,
  parseErasedAlias,
  registrationErasureUpdate,
  subjectEmailLookupValues,
  subjectErasureHash,
  volunteerProfileErasureUpdate,
  writeErasureGroups,
} from './subject';

type VolunteerLookup =
  | { kind: 'exact'; email: string }
  | { kind: 'subject'; email: string; legacy: string; hash: string; prefix: string };

/**
 * Original-email lookup expands to the legacy canonical alias and to
 * derived aliases with that exact subject hash. An already-anonymized
 * request stays on that exact mailbox: it is not hashed again, and it does
 * not expand to other aliases.
 */
function volunteerLookup(subjectEmail: string): VolunteerLookup {
  const email = normalizeSubjectEmail(subjectEmail);
  if (parseErasedAlias(email) || isAnonymizedEmail(email)) {
    return { kind: 'exact', email };
  }
  const hash = subjectErasureHash(email);
  return {
    kind: 'subject',
    email,
    legacy: anonymizeEmail(email),
    hash,
    prefix: `erased+${hash}.`,
  };
}

function volunteerFieldMatches(
  value: string | null | undefined,
  lookup: VolunteerLookup
): boolean {
  if (!value) return false;
  const email = normalizeSubjectEmail(value);
  if (lookup.kind === 'exact') return email === lookup.email;
  if (email === lookup.email || email === lookup.legacy) return true;
  const parsed = parseErasedAlias(email);
  return parsed?.kind === 'derived' && parsed.hash === lookup.hash;
}

function volunteerProfileWhere(lookup: VolunteerLookup): Prisma.VolunteerProfileWhereInput {
  if (lookup.kind === 'exact') {
    return {
      OR: [
        { emailNormalized: { equals: lookup.email, mode: 'insensitive' } },
        { email: { equals: lookup.email, mode: 'insensitive' } },
      ],
    };
  }
  const exact = [lookup.email, lookup.legacy];
  return {
    OR: [
      ...exact.flatMap((email) => [
        { emailNormalized: { equals: email, mode: 'insensitive' as const } },
        { email: { equals: email, mode: 'insensitive' as const } },
      ]),
      {
        emailNormalized: { startsWith: lookup.prefix, mode: 'insensitive' as const },
      },
      { email: { startsWith: lookup.prefix, mode: 'insensitive' as const } },
    ],
  };
}

type VolunteerProfileRow = VolunteerProfilePiiSnapshot & {
  id: string;
  eventId: string;
  createdAt: Date;
  updatedAt: Date;
};

type VolunteerGrantRow = {
  id: string;
  profileId: string;
  benefitKey: string;
  labelSnapshot: string;
  conditionsSnapshot: string;
  status: string;
  fulfilledAt: Date | null;
  fulfilledById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type VolunteerAcceptanceRow = {
  id: string;
  eventId: string;
  profileId: string;
  waiverVersionId: string;
  textSnapshot: string;
  textSha256: string;
  typedName: string;
  acceptedAt: Date;
  waiverVersion?: {
    id: string;
    eventId: string;
    version: number;
  } | null;
};

/**
 * Volunteer profiles for this subject. An original email matches that
 * mailbox, the legacy canonical alias, and derived aliases whose full
 * subject hash and suffix shape match. An already-anonymized request
 * matches that exact mailbox only. Organizer actor ids are never subject
 * identities. `eventId` on the request is a label only; it does not narrow
 * this query.
 */
async function findSubjectVolunteerProfiles(
  db: DataSubjectDb,
  subjectEmail: string
): Promise<VolunteerProfileRow[]> {
  const lookup = volunteerLookup(subjectEmail);
  const rows = await db.volunteerProfile.findMany({
    where: volunteerProfileWhere(lookup),
  });
  return rows.filter(
    (row) =>
      volunteerFieldMatches(row.emailNormalized, lookup) ||
      volunteerFieldMatches(row.email, lookup)
  );
}

async function findSubjectVolunteerEvidence(
  db: DataSubjectDb,
  profiles: readonly VolunteerProfileRow[]
): Promise<{
  grants: VolunteerGrantRow[];
  acceptances: VolunteerAcceptanceRow[];
}> {
  if (profiles.length === 0) {
    return { grants: [], acceptances: [] };
  }
  const profileIds = profiles.map((profile) => profile.id);
  const eventByProfile = new Map(
    profiles.map((profile) => [profile.id, profile.eventId])
  );
  const [grants, acceptances] = await Promise.all([
    db.volunteerBenefitGrant.findMany({
      where: { profileId: { in: profileIds } },
    }),
    db.volunteerWaiverAcceptance.findMany({
      where: { profileId: { in: profileIds } },
      include: {
        waiverVersion: {
          select: { id: true, eventId: true, version: true },
        },
      },
    }),
  ]);
  const idSet = new Set(profileIds);
  return {
    grants: grants.filter((grant) => idSet.has(grant.profileId)),
    acceptances: acceptances.filter((acceptance) => {
      const profileEventId = eventByProfile.get(acceptance.profileId);
      return (
        idSet.has(acceptance.profileId) &&
        profileEventId != null &&
        acceptance.eventId === profileEventId
      );
    }),
  };
}

function serializeVolunteerProfile(profile: VolunteerProfileRow) {
  return {
    id: profile.id,
    eventId: profile.eventId,
    email: profile.email,
    emailNormalized: profile.emailNormalized,
    name: profile.name,
    phone: profile.phone,
    interests: profile.interests,
    availability: profile.availability,
    skills: profile.skills,
    otherHelp: profile.otherHelp,
    internalNotes: profile.internalNotes,
    status: profile.status,
    statusUpdatedAt: profile.statusUpdatedAt,
    statusUpdatedById: profile.statusUpdatedById,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

function serializeVolunteerGrant(grant: VolunteerGrantRow) {
  return {
    id: grant.id,
    profileId: grant.profileId,
    benefitKey: grant.benefitKey,
    labelSnapshot: grant.labelSnapshot,
    conditionsSnapshot: grant.conditionsSnapshot,
    status: grant.status,
    fulfilledAt: grant.fulfilledAt,
    fulfilledById: grant.fulfilledById,
    createdAt: grant.createdAt,
    updatedAt: grant.updatedAt,
  };
}

/**
 * Subject-owned acceptance fields only. Waiver-version catalog text is not
 * copied, and a version from another event contributes no version number.
 */
function serializeVolunteerAcceptance(
  acceptance: VolunteerAcceptanceRow,
  profileEventId: string | undefined
) {
  const versionRow = acceptance.waiverVersion;
  const version =
    versionRow &&
    profileEventId != null &&
    acceptance.eventId === profileEventId &&
    versionRow.eventId === acceptance.eventId
      ? versionRow.version
      : null;
  return {
    id: acceptance.id,
    eventId: acceptance.eventId,
    profileId: acceptance.profileId,
    waiverVersionId: acceptance.waiverVersionId,
    version,
    textSnapshot: acceptance.textSnapshot,
    textSha256: acceptance.textSha256,
    typedName: acceptance.typedName,
    acceptedAt: acceptance.acceptedAt,
  };
}

/**
 * Filter export rows so only the subject appears. Used by pure tests and as a
 * defense-in-depth check before serializing an export artifact.
 */
export function filterExportRowsToSubject<
  T extends { email?: string | null; clerkUserId?: string | null },
>(
  rows: T[],
  subjectEmail: string,
  subjectClerkUserIds: ReadonlySet<string>
): T[] {
  const emails = new Set(
    subjectEmailLookupValues(subjectEmail).map((e) => e.toLowerCase())
  );
  return rows.filter((row) => {
    if (row.email && emails.has(row.email.trim().toLowerCase())) return true;
    if (row.clerkUserId && subjectClerkUserIds.has(row.clerkUserId)) return true;
    return false;
  });
}

export type DataSubjectExportBundle = {
  exportedAt: string;
  subjectEmail: string;
  subjectClerkUserIds: string[];
  registrations: unknown[];
  scholarshipApplications: unknown[];
  virtualRegistrations: unknown[];
  ticketOrders: unknown[];
  groupSeats: unknown[];
  cfpSubmissions: unknown[];
  speakerComms: unknown[];
  volunteerProfiles: unknown[];
  volunteerBenefitGrants: unknown[];
  volunteerWaiverAcceptances: unknown[];
};

export type ExportDataSubjectResult = {
  requestId: string;
  status: 'COMPLETED';
  alreadyEmpty: boolean;
  bundle: DataSubjectExportBundle;
  json: string;
  csv: string;
};

function registrationsToCsv(
  registrations: Array<{
    id: string;
    eventId: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string | null;
    organization: string | null;
    jobTitle: string | null;
    status: string;
    clerkUserId: string | null;
    createdAt: Date;
    event?: { slug: string; name: string } | null;
  }>
): string {
  const header = [
    'registrationId',
    'eventSlug',
    'eventName',
    'firstName',
    'lastName',
    'email',
    'phone',
    'organization',
    'jobTitle',
    'status',
    'clerkUserId',
    'createdAt',
  ];
  const escape = (value: string | null | undefined) => {
    const raw = value ?? '';
    // Prefix formula-triggering leading characters so Excel/Sheets treat the
    // cell as literal text. Quote-escaping still runs on the prefixed value.
    const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [header.join(',')];
  for (const r of registrations) {
    lines.push(
      [
        r.id,
        r.event?.slug ?? '',
        r.event?.name ?? '',
        r.firstName,
        r.lastName,
        r.email,
        r.phone,
        r.organization,
        r.jobTitle,
        r.status,
        r.clerkUserId,
        r.createdAt.toISOString(),
      ]
        .map((v) => escape(v == null ? '' : String(v)))
        .join(',')
    );
  }
  return lines.join('\n');
}

/**
 * EXPORT: gather the subject's data, create a COMPLETED DataSubjectRequest,
 * and write an AuditLog trail entry. Never includes other subjects' rows.
 */

/** Open sealed registration answers so DSR export never returns ciphertext. */
function withOpenedRegistrationAnswers<T extends { answers?: Array<{ value: unknown } & Record<string, unknown>> }>(
  registrations: T[]
): T[] {
  return registrations.map((reg) => {
    if (!reg.answers) return reg;
    return {
      ...reg,
      answers: reg.answers.map((answer) => ({
        ...answer,
        value: openRegistrationAnswerValue(answer.value),
      })),
    };
  });
}

export async function exportDataSubject(
  db: DataSubjectDb,
  input: {
    subjectEmail: string;
    requestedByClerkId: string | null;
    eventId?: string | null;
  }
): Promise<ExportDataSubjectResult> {
  const subjectEmail = normalizeSubjectEmail(input.subjectEmail);
  if (!isValidSubjectEmail(subjectEmail)) {
    throw new Error('Invalid subject email');
  }

  const request = await db.dataSubjectRequest.create({
    data: {
      type: 'EXPORT',
      subjectEmail,
      status: 'PROCESSING',
      requestedByClerkId: input.requestedByClerkId,
      eventId: input.eventId ?? null,
      notes: 'Export in progress',
    },
  });

  try {
    const { registrations, clerkUserIds } = await findSubjectRegistrations(
      db,
      subjectEmail
    );
    const clerkIdSet = new Set(clerkUserIds);
    const emails = subjectEmailLookupValues(subjectEmail);

    const emailOr: Prisma.ScholarshipApplicationWhereInput[] = emails.map(
      (email) => ({ email: { equals: email, mode: 'insensitive' as const } })
    );

    const [
      scholarshipApplications,
      virtualRegistrations,
      ticketOrders,
      groupSeats,
      cfpSubmissions,
      speakerComms,
      volunteerProfiles,
    ] = await Promise.all([
      db.scholarshipApplication.findMany({
        where: { OR: emailOr },
      }),
      db.virtualRegistration.findMany({
        where: {
          OR: [
            ...emails.map((email) => ({
              email: { equals: email, mode: 'insensitive' as const },
            })),
            ...(registrations.length
              ? [{ registrationId: { in: registrations.map((r) => r.id) } }]
              : []),
          ],
        },
      }),
      db.ticketOrder.findMany({
        where: {
          OR: emails.flatMap((email) => [
            {
              purchaserEmail: {
                equals: email,
                mode: 'insensitive' as const,
              },
            },
            {
              billingEmail: { equals: email, mode: 'insensitive' as const },
            },
          ]),
        },
      }),
      db.groupSeat.findMany({
        where: {
          OR: [
            ...emails.map((email) => ({
              inviteEmail: { equals: email, mode: 'insensitive' as const },
            })),
            ...(registrations.length
              ? [{ registrationId: { in: registrations.map((r) => r.id) } }]
              : []),
          ],
        },
      }),
      db.cfpSubmission.findMany({
        where: {
          OR: [
            ...emails.map((email) => ({
              email: { equals: email, mode: 'insensitive' as const },
            })),
            ...(clerkUserIds.length
              ? [{ clerkUserId: { in: clerkUserIds } }]
              : []),
          ],
        },
      }),
      db.speakerComm.findMany({
        where: {
          OR: emails.map((email) => ({
            recipientEmail: {
              equals: email,
              mode: 'insensitive' as const,
            },
          })),
        },
      }),
      findSubjectVolunteerProfiles(db, subjectEmail),
    ]);
    const { grants: volunteerGrants, acceptances: volunteerAcceptances } =
      await findSubjectVolunteerEvidence(db, volunteerProfiles);
    const eventByProfile = new Map(
      volunteerProfiles.map((profile) => [profile.id, profile.eventId])
    );
    const scopedVolunteerProfiles = volunteerProfiles.map(serializeVolunteerProfile);
    const scopedVolunteerGrants = volunteerGrants.map(serializeVolunteerGrant);
    const scopedVolunteerAcceptances = volunteerAcceptances.map((acceptance) =>
      serializeVolunteerAcceptance(
        acceptance,
        eventByProfile.get(acceptance.profileId)
      )
    );

    // Defense in depth: drop any row that does not match subject email or clerk id.
    const scopedCfp = filterExportRowsToSubject(
      cfpSubmissions,
      subjectEmail,
      clerkIdSet
    );
    const scopedRegs = withOpenedRegistrationAnswers(
      filterExportRowsToSubject(
        registrations,
        subjectEmail,
        clerkIdSet
      )
    );

    const bundle: DataSubjectExportBundle = {
      exportedAt: new Date().toISOString(),
      subjectEmail,
      subjectClerkUserIds: clerkUserIds,
      registrations: scopedRegs,
      scholarshipApplications,
      virtualRegistrations,
      ticketOrders,
      groupSeats,
      cfpSubmissions: scopedCfp,
      speakerComms,
      volunteerProfiles: scopedVolunteerProfiles,
      volunteerBenefitGrants: scopedVolunteerGrants,
      volunteerWaiverAcceptances: scopedVolunteerAcceptances,
    };

    const json = JSON.stringify(bundle, null, 2);
    const csv = registrationsToCsv(scopedRegs);

    const completedAt = new Date();
    await db.dataSubjectRequest.update({
      where: { id: request.id },
      data: {
        status: 'COMPLETED',
        completedAt,
        notes: `Export completed: ${scopedRegs.length} registration(s), ${scholarshipApplications.length} scholarship app(s), ${virtualRegistrations.length} virtual reg(s), ${ticketOrders.length} order(s), ${cfpSubmissions.length} CFP submission(s), ${scopedVolunteerProfiles.length} volunteer profile(s), ${scopedVolunteerGrants.length} volunteer benefit grant(s), ${scopedVolunteerAcceptances.length} volunteer waiver acceptance(s).`,
        resultUrl: null,
      },
    });

    await db.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId: input.requestedByClerkId ?? 'unknown',
        action: 'data_subject.export',
        entityType: 'DataSubjectRequest',
        entityId: request.id,
        diff: {
          subjectEmail,
          registrationIds: scopedRegs.map((r) => r.id),
          registrationCount: scopedRegs.length,
          scholarshipCount: scholarshipApplications.length,
          virtualRegistrationCount: virtualRegistrations.length,
          ticketOrderCount: ticketOrders.length,
          cfpSubmissionCount: scopedCfp.length,
          volunteerProfileCount: scopedVolunteerProfiles.length,
          volunteerProfileIds: scopedVolunteerProfiles.map((profile) => profile.id),
          volunteerBenefitGrantCount: scopedVolunteerGrants.length,
          volunteerWaiverAcceptanceCount: scopedVolunteerAcceptances.length,
        },
      },
    });

    return {
      requestId: request.id,
      status: 'COMPLETED',
      alreadyEmpty:
        scopedRegs.length === 0 &&
        scholarshipApplications.length === 0 &&
        virtualRegistrations.length === 0 &&
        ticketOrders.length === 0 &&
        scopedCfp.length === 0 &&
        scopedVolunteerProfiles.length === 0 &&
        scopedVolunteerGrants.length === 0 &&
        scopedVolunteerAcceptances.length === 0,
      bundle,
      json,
      csv,
    };
  } catch (err) {
    await db.dataSubjectRequest.update({
      where: { id: request.id },
      data: {
        status: 'FAILED',
        notes: err instanceof Error ? err.message : 'Export failed',
        completedAt: new Date(),
      },
    });
    throw err;
  }
}

/**
 * ERASE / ANONYMIZE: redacts PII in place across the subject's records.
 * Idempotent: already-erased subjects complete successfully with no further
 * field changes (still records a COMPLETED request + audit note).
 *
 * Known limit: volunteer profiles stay one update per row. The erased alias
 * is `volunteerErasedAlias(subjectEmail, profile.id)`, so profiles cannot
 * share a payload. Every other subject write in this function is set-based.
 */
export async function eraseDataSubject(
  db: DataSubjectTransactionalDb,
  input: {
    subjectEmail: string;
    requestedByClerkId: string | null;
    eventId?: string | null;
    /** Must be exactly true — server actions enforce a UI confirmation step. */
    confirm: true;
  }
): Promise<EraseDataSubjectResult> {
  if (input.confirm !== true) {
    throw new Error('Erasure requires explicit confirmation');
  }

  const subjectEmail = normalizeSubjectEmail(input.subjectEmail);
  if (!isValidSubjectEmail(subjectEmail)) {
    throw new Error('Invalid subject email');
  }

  const anonymizedEmail = anonymizeEmail(subjectEmail);

  const request = await db.dataSubjectRequest.create({
    data: {
      type: 'ERASURE',
      subjectEmail,
      status: 'PROCESSING',
      requestedByClerkId: input.requestedByClerkId,
      eventId: input.eventId ?? null,
      notes: 'Erasure in progress',
    },
  });

  try {
    // PROCESSING row is created OUTSIDE the transaction so a crash still
    // leaves a watchdog-visible request. Erasure writes, the COMPLETED
    // receipt, and the audit trail commit together on `tx`; the catch-path
    // FAILED write stays on `db` so it can run after a rollback.
    //
    // Serializable gives one valid serial order. It does not abort every
    // insert this predicate missed unless that insert forms a dependency
    // cycle. An overlapping new application can serialize after this
    // erasure and stay a newly submitted profile. `submitVolunteerApplication`
    // writes a waiver acceptance only together with a new profile; a
    // duplicate email returns before any write, so evidence is not
    // retrofitted onto an existing profile. An acceptance this transaction
    // does see throws manual review before any subject write, the
    // transaction rolls back, and the outer request is marked FAILED.
    // P2034 is retried a bounded number of times. This does not take a
    // shared lock or change the application writer.
    // `withSerializableRetry` itself is bound to the global client, so the
    // attempt loop stays here on the injected `db`.
    for (let attempt = 1; attempt <= ERASE_SERIALIZABLE_ATTEMPTS; attempt++) {
      try {
        return await db.$transaction(
      async (tx) => {
        const { registrations } = await findSubjectRegistrations(tx, subjectEmail);
        const emails = subjectEmailLookupValues(subjectEmail);
        const emailOr = emails.map((email) => ({
          email: { equals: email, mode: 'insensitive' as const },
        }));

        const liveRegs = registrations.filter((r) => !isRegistrationErased(r));
        // Empty subject (never had data) is still a successful COMPLETED erasure
        // for the ledger; "alreadyErased" when every matched reg is already redacted.
        const allMatchedAlreadyErased =
          registrations.length > 0 && liveRegs.length === 0;

        const volunteerProfiles = await findSubjectVolunteerProfiles(
          tx,
          subjectEmail
        );
        const { grants: volunteerGrants, acceptances: volunteerAcceptances } =
          await findSubjectVolunteerEvidence(tx, volunteerProfiles);
        if (volunteerAcceptances.length > 0) {
          throw new VolunteerWaiverErasureManualReviewError();
        }

        let registrationsUpdated = 0;
        let scholarshipApplicationsUpdated = 0;
        let virtualRegistrationsUpdated = 0;
        let ticketOrdersUpdated = 0;
        let groupSeatsUpdated = 0;
        let cfpSubmissionsUpdated = 0;
        let speakerCommsUpdated = 0;
        let volunteerProfilesUpdated = 0;
        let volunteerBenefitGrantsUpdated = 0;

        if (liveRegs.length > 0 || !allMatchedAlreadyErased) {
          // Group by the payload of registrationErasureUpdate(current email).
          if (liveRegs.length > 0) {
            registrationsUpdated += await writeErasureGroups(
              (args) => tx.registration.updateMany(args),
              groupByErasurePayload(liveRegs, (reg) =>
                registrationErasureUpdate(reg.email)
              )
            );
            // One answer redaction for every live registration, including
            // registrations that have no answers.
            await tx.registrationAnswer.updateMany({
              where: { registrationId: { in: liveRegs.map((reg) => reg.id) } },
              data: { value: '[redacted]' },
            });
          }

          // Scholarship apps by subject email (not already erased).
          const scholarships = await tx.scholarshipApplication.findMany({
            where: { OR: emailOr },
          });
          const liveScholarships = scholarships.filter(
            (row) =>
              !(
                row.firstName === REDACTED_NAME &&
                row.lastName === REDACTED_NAME &&
                isAnonymizedEmail(row.email) &&
                row.phone == null
              )
          );
          scholarshipApplicationsUpdated += await writeErasureGroups(
            (args) => tx.scholarshipApplication.updateMany(args),
            groupByErasurePayload(liveScholarships, (row) => ({
              firstName: REDACTED_NAME,
              lastName: REDACTED_NAME,
              email: isAnonymizedEmail(row.email)
                ? row.email
                : anonymizeEmail(row.email),
              phone: null,
              organization: null,
              linkedinUrl: null,
              xHandle: null,
              referredBy: null,
              categoryDetail: null,
              careerSituation: '[redacted]',
              whyAttending: '[redacted]',
            }))
          );

          const virtuals = await tx.virtualRegistration.findMany({
            where: {
              OR: [
                ...emailOr,
                ...(registrations.length
                  ? [{ registrationId: { in: registrations.map((r) => r.id) } }]
                  : []),
              ],
            },
          });
          const liveVirtuals = virtuals.filter(
            (row) =>
              !(
                row.firstName === REDACTED_NAME &&
                row.lastName === REDACTED_NAME &&
                isAnonymizedEmail(row.email)
              )
          );
          virtualRegistrationsUpdated += await writeErasureGroups(
            (args) => tx.virtualRegistration.updateMany(args),
            groupByErasurePayload(liveVirtuals, (row) => ({
              firstName: REDACTED_NAME,
              lastName: REDACTED_NAME,
              email: isAnonymizedEmail(row.email)
                ? row.email
                : anonymizeEmail(row.email),
              organization: null,
            }))
          );

          const orders = await tx.ticketOrder.findMany({
            where: {
              OR: emails.flatMap((email) => [
                {
                  purchaserEmail: {
                    equals: email,
                    mode: 'insensitive' as const,
                  },
                },
                {
                  billingEmail: { equals: email, mode: 'insensitive' as const },
                },
              ]),
            },
          });
          const liveOrders = orders.filter((order) => {
            const purchaserDone =
              order.purchaserFirstName === REDACTED_NAME &&
              isAnonymizedEmail(order.purchaserEmail);
            const billingDone =
              order.billingContactName === REDACTED_NAME &&
              isAnonymizedEmail(order.billingEmail);
            return !(purchaserDone && billingDone);
          });
          ticketOrdersUpdated += await writeErasureGroups(
            (args) => tx.ticketOrder.updateMany(args),
            groupByErasurePayload(liveOrders, (order) => ({
              purchaserFirstName: REDACTED_NAME,
              purchaserLastName: REDACTED_NAME,
              purchaserEmail: isAnonymizedEmail(order.purchaserEmail)
                ? order.purchaserEmail
                : anonymizeEmail(order.purchaserEmail),
              billingCompany: order.billingCompany
                ? REDACTED_NAME
                : order.billingCompany,
              billingContactName: REDACTED_NAME,
              billingEmail: isAnonymizedEmail(order.billingEmail)
                ? order.billingEmail
                : anonymizeEmail(order.billingEmail),
              billingAddress: '[redacted]',
              taxId: null,
            }))
          );

          const seats = await tx.groupSeat.findMany({
            where: {
              OR: [
                ...emails.map((email) => ({
                  inviteEmail: { equals: email, mode: 'insensitive' as const },
                })),
                ...(registrations.length
                  ? [{ registrationId: { in: registrations.map((r) => r.id) } }]
                  : []),
              ],
            },
          });
          const liveSeats = seats.filter(
            (seat) =>
              seat.inviteEmail != null && !isAnonymizedEmail(seat.inviteEmail)
          );
          groupSeatsUpdated += await writeErasureGroups(
            (args) => tx.groupSeat.updateMany(args),
            groupByErasurePayload(liveSeats, (seat) => ({
              inviteEmail: anonymizeEmail(seat.inviteEmail as string),
            }))
          );

          const clerkUserIds = [
            ...new Set(
              registrations
                .map((r) => r.clerkUserId)
                .filter(
                  (id): id is string => typeof id === "string" && id.length > 0,
                ),
            ),
          ];
          const cfps = await tx.cfpSubmission.findMany({
            where: {
              OR: [
                ...emailOr,
                ...(clerkUserIds.length
                  ? [{ clerkUserId: { in: clerkUserIds } }]
                  : []),
              ],
            },
          });
          const liveCfps = cfps.filter(
            (row) =>
              !(
                row.firstName === REDACTED_NAME &&
                row.lastName === REDACTED_NAME &&
                isAnonymizedEmail(row.email)
              )
          );
          cfpSubmissionsUpdated += await writeErasureGroups(
            (args) => tx.cfpSubmission.updateMany(args),
            groupByErasurePayload(liveCfps, (row) => ({
              firstName: REDACTED_NAME,
              lastName: REDACTED_NAME,
              email: isAnonymizedEmail(row.email)
                ? row.email
                : anonymizeEmail(row.email),
              bio: '[redacted]',
              photoUrl: null,
              organization: null,
              jobTitle: null,
              linkedinUrl: null,
              xHandle: null,
              youtubeUrl: null,
              websiteUrl: null,
              speakerNotes: null,
              travelDetails: null,
              avNeeds: null,
              shirtSize: null,
            }))
          );

          const comms = await tx.speakerComm.findMany({
            where: {
              OR: emails.map((email) => ({
                recipientEmail: {
                  equals: email,
                  mode: 'insensitive' as const,
                },
              })),
            },
          });
          const liveComms = comms.filter(
            (row) =>
              !(
                row.recipientName === REDACTED_NAME &&
                isAnonymizedEmail(row.recipientEmail)
              )
          );
          speakerCommsUpdated += await writeErasureGroups(
            (args) => tx.speakerComm.updateMany(args),
            groupByErasurePayload(liveComms, (row) => ({
              recipientName: REDACTED_NAME,
              recipientEmail: isAnonymizedEmail(row.recipientEmail)
                ? row.recipientEmail
                : anonymizeEmail(row.recipientEmail),
              body: '[redacted]',
              subject: row.subject ? '[redacted]' : row.subject,
            }))
          );
        }

        // Independent of the registration-centric skip above. An already
        // erased registration must not leave a live volunteer profile in place.
        // Profiles stay per-row: the alias includes profile.id, so they do
        // not share a payload. Grants share one payload and are set-based.
        for (const profile of volunteerProfiles) {
          if (!isVolunteerProfileErased(profile)) {
            await tx.volunteerProfile.update({
              where: { id: profile.id },
              data: volunteerProfileErasureUpdate(subjectEmail, {
                id: profile.id,
                email: profile.email,
              }),
            });
            volunteerProfilesUpdated += 1;
          }
        }
        const grantsToRedact = volunteerGrants.filter(
          (grant) => !isVolunteerGrantTextRedacted(grant)
        );
        if (grantsToRedact.length > 0) {
          const redacted = await tx.volunteerBenefitGrant.updateMany({
            where: { id: { in: grantsToRedact.map((grant) => grant.id) } },
            data: {
              labelSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
              conditionsSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
            },
          });
          volunteerBenefitGrantsUpdated += erasureWriteCount(redacted);
        }

        const volunteerWrites =
          volunteerProfilesUpdated + volunteerBenefitGrantsUpdated;
        const volunteersAbsent = volunteerProfiles.length === 0;
        const volunteersAlreadyErased =
          !volunteersAbsent &&
          volunteerWrites === 0 &&
          volunteerProfiles.every((profile) => isVolunteerProfileErased(profile)) &&
          volunteerGrants.every((grant) => isVolunteerGrantTextRedacted(grant));
        const registrationSideQuiet =
          registrationsUpdated === 0 &&
          scholarshipApplicationsUpdated === 0 &&
          virtualRegistrationsUpdated === 0 &&
          ticketOrdersUpdated === 0 &&
          groupSeatsUpdated === 0 &&
          cfpSubmissionsUpdated === 0 &&
          speakerCommsUpdated === 0;

        // Nothing matched at all is still a COMPLETED no-op. Already-erased
        // volunteer profiles count on their own, not only through registrations.
        const noopSuccess =
          registrations.length === 0 &&
          volunteersAbsent &&
          registrationSideQuiet &&
          volunteerWrites === 0;
        const alreadyErased =
          noopSuccess ||
          (volunteerWrites === 0 &&
            registrationSideQuiet &&
            (volunteersAbsent || volunteersAlreadyErased) &&
            (allMatchedAlreadyErased ||
              volunteersAlreadyErased ||
              isAnonymizedEmail(subjectEmail) ||
              registrations.some((r) => isRegistrationErased(r))));

        const completedAt = new Date();
        await tx.dataSubjectRequest.update({
          where: { id: request.id },
          data: {
            status: 'COMPLETED',
            completedAt,
            notes: noopSuccess
              ? 'Erasure completed (no matching records; no-op).'
              : alreadyErased
                ? 'Erasure completed (already anonymized; idempotent no-op).'
                : `Erasure completed: anonymized ${registrationsUpdated} registration(s), ${scholarshipApplicationsUpdated} scholarship app(s), ${virtualRegistrationsUpdated} virtual reg(s), ${ticketOrdersUpdated} order(s), ${cfpSubmissionsUpdated} CFP submission(s), ${volunteerProfilesUpdated} volunteer profile(s), ${volunteerBenefitGrantsUpdated} volunteer benefit grant(s).`,
          },
        });

        await tx.auditLog.create({
          data: {
            actorType: 'HUMAN',
            actorId: input.requestedByClerkId ?? 'unknown',
            action: 'data_subject.erasure',
            entityType: 'DataSubjectRequest',
            entityId: request.id,
            diff: {
              subjectEmail,
              anonymizedEmail,
              alreadyErased,
              registrationsUpdated,
              registrationIds: registrations.map((r) => r.id),
              scholarshipApplicationsUpdated,
              virtualRegistrationsUpdated,
              ticketOrdersUpdated,
              groupSeatsUpdated,
              cfpSubmissionsUpdated,
              speakerCommsUpdated,
              volunteerProfilesUpdated,
              volunteerProfileIds: volunteerProfiles.map((profile) => profile.id),
              volunteerBenefitGrantsUpdated,
            },
          },
        });

        return {
          requestId: request.id,
          status: 'COMPLETED',
          alreadyErased,
          registrationsUpdated,
          scholarshipApplicationsUpdated,
          virtualRegistrationsUpdated,
          ticketOrdersUpdated,
          groupSeatsUpdated,
          cfpSubmissionsUpdated,
          speakerCommsUpdated,
          volunteerProfilesUpdated,
          volunteerBenefitGrantsUpdated,
          anonymizedEmail,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
        maxWait: ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
      }
        );
      } catch (error) {
        if (!isSerializationConflict(error) || attempt === ERASE_SERIALIZABLE_ATTEMPTS) {
          throw error;
        }
      }
    }
    throw new Error('Erasure serialization conflict');
  } catch (err) {
    await db.dataSubjectRequest.update({
      where: { id: request.id },
      data: {
        status: 'FAILED',
        notes: err instanceof Error ? err.message : 'Erasure failed',
        completedAt: new Date(),
      },
    });
    throw err;
  }
}

export type {
  DataSubjectRequestType,
  DataSubjectRequestStatus,
  DataSubjectDb,
  DataSubjectTransactionalDb,
  RegistrationPiiSnapshot,
  VolunteerProfilePiiSnapshot,
  EraseDataSubjectResult,
} from './subject';
export {
  REDACTED_NAME,
  REDACTED_VOLUNTEER_GRANT_TEXT,
  VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR,
  VolunteerWaiverErasureManualReviewError,
  ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
  ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
  normalizeSubjectEmail,
  isValidSubjectEmail,
  anonymizeEmail,
  isAnonymizedEmail,
  isRegistrationErased,
  registrationErasureUpdate,
  subjectEmailLookupValues,
  isVolunteerProfileErased,
  isVolunteerGrantTextRedacted,
  volunteerErasedAlias,
  volunteerProfileErasureUpdate,
} from './subject';
