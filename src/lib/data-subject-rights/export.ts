/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from '@prisma/client';
import { openRegistrationAnswerValue } from '@/lib/registration-answer-encryption';

import { claimSubjectLedger, subjectLedgerKey } from './alias';
import { exportSubjectCoverage, subjectCoverageContext } from './coverage';
import type { DataSubjectDb } from './subject';
import {
  findSubjectRegistrations,
  isValidSubjectEmail,
  normalizeSubjectEmail,
  subjectEmailLookupValues,
  verifiedClerkIdsForSubject,
} from './subject';
import {
  findSubjectVolunteerEvidence,
  findSubjectVolunteerProfiles,
  serializeVolunteerAcceptance,
  serializeVolunteerGrant,
  serializeVolunteerProfile,
} from './volunteers';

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
  coverage: Record<string, unknown[]>;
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
    /** Included only when the request itself supplies a phone. Never learned from a row. */
    subjectPhone?: string | null;
  }
): Promise<ExportDataSubjectResult> {
  const subjectEmail = normalizeSubjectEmail(input.subjectEmail);
  if (!isValidSubjectEmail(subjectEmail)) {
    throw new Error('Invalid subject email');
  }
  const ledgerKey = subjectLedgerKey(subjectEmail);
  await claimSubjectLedger(db, subjectEmail);

  const request = await db.dataSubjectRequest.create({
    data: {
      type: 'EXPORT',
      subjectEmail: ledgerKey,
      status: 'PROCESSING',
      requestedByClerkId: input.requestedByClerkId,
      eventId: input.eventId ?? null,
      notes: 'Export in progress',
    },
  });

  try {
    const verifiedClerkIds = await verifiedClerkIdsForSubject(subjectEmail);
    const { registrations } = await findSubjectRegistrations(db, subjectEmail);
    const clerkIdSet = new Set(verifiedClerkIds);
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
          OR: emails.map((email) => ({
            email: { equals: email, mode: 'insensitive' as const },
          })),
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
          OR: emails.map((email) => ({
            inviteEmail: { equals: email, mode: 'insensitive' as const },
          })),
        },
      }),
      db.cfpSubmission.findMany({
        where: {
          OR: [
            ...emails.map((email) => ({
              email: { equals: email, mode: 'insensitive' as const },
            })),
            ...(verifiedClerkIds.length
              ? [{ clerkUserId: { in: verifiedClerkIds } }]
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
    const coverage = await exportSubjectCoverage(
      db,
      subjectCoverageContext({
        subjectEmail,
        clerkIds: verifiedClerkIds,
        phones: input.subjectPhone ? [input.subjectPhone] : [],
        // Own rows matched by the fixed email or verified Clerk id. Not linked ids.
        registrationIds: registrations.map((row) => row.id),
        cfpIds: cfpSubmissions.map((row) => row.id),
        volunteerIds: volunteerProfiles.map((row) => row.id),
      }),
    );
    const coverageCount = Object.values(coverage).reduce(
      (count, rows) => count + rows.length,
      0,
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
      subjectClerkUserIds: verifiedClerkIds,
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
      coverage,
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
          subjectEmail: ledgerKey,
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
        groupSeats.length === 0 &&
        scopedCfp.length === 0 &&
        scopedVolunteerProfiles.length === 0 &&
        scopedVolunteerGrants.length === 0 &&
        scopedVolunteerAcceptances.length === 0 &&
        coverageCount === 0,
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
