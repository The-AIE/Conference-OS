/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { subjectLedgerKey, erasureKeyBytes, discoverLedgerIds, rewriteDiscoveredLedger } from './alias';
import { EXPORT_PROCESS_ACTION, processReceipt, processActor } from './receipts';
import type { Prisma } from '@prisma/client';
import { openRegistrationAnswerValue } from '@/lib/registration-answer-encryption';

import { runErasureTransaction, type DataSubjectTransactionalDb } from './subject';
import {
  findSubjectRegistrations,
  isValidSubjectEmail,
  normalizeSubjectEmail,
  subjectEmailLookupValues,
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
  db: DataSubjectTransactionalDb,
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

  erasureKeyBytes();
  const actorId = processActor(input.requestedByClerkId);
  const ledgerIds = await discoverLedgerIds(db, subjectEmail);
  await runErasureTransaction(db, tx => rewriteDiscoveredLedger(tx, subjectEmail, ledgerIds));
  const request = await db.dataSubjectRequest.create({
    data: {
      type: 'EXPORT',
      subjectEmail: subjectLedgerKey(subjectEmail),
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

    await runErasureTransaction(db, async tx => {
      const completedAt = new Date();
      await tx.dataSubjectRequest.update({
        where: { id: request.id, status: 'PROCESSING' },
        data: {
          activeErasureKey: null,
          status: 'COMPLETED',
          completedAt,
          notes: `Export completed: ${scopedRegs.length} registration(s), ${scholarshipApplications.length} scholarship app(s), ${virtualRegistrations.length} virtual reg(s), ${ticketOrders.length} order(s), ${cfpSubmissions.length} CFP submission(s), ${scopedVolunteerProfiles.length} volunteer profile(s), ${scopedVolunteerGrants.length} volunteer benefit grant(s), ${scopedVolunteerAcceptances.length} volunteer waiver acceptance(s).`,
          resultUrl: null,
        },
      });

      await tx.auditLog.create({
        data: {
          actorType: 'HUMAN',
          actorId,
          action: EXPORT_PROCESS_ACTION,
          entityType: 'DataSubjectRequest',
          entityId: request.id,
          diff: processReceipt({
            subjectEmail, requestId: request.id, status: 'COMPLETED',
            counts: {
              registrationCount: scopedRegs.length,
              scholarshipCount: scholarshipApplications.length,
              virtualRegistrationCount: virtualRegistrations.length,
              ticketOrderCount: ticketOrders.length,
              cfpSubmissionCount: scopedCfp.length,
              volunteerProfileCount: scopedVolunteerProfiles.length,
              volunteerBenefitGrantCount: scopedVolunteerGrants.length,
              volunteerWaiverAcceptanceCount: scopedVolunteerAcceptances.length,
            },
          }),
        },
      });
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
    await db.dataSubjectRequest.updateMany({
      where: { id: request.id, status: 'PROCESSING' },
      data: {
        activeErasureKey: null,
        status: 'FAILED',
        notes: 'EXPORT_FAILED',
        completedAt: new Date(),
      },
    });
    throw err;
  }
}
