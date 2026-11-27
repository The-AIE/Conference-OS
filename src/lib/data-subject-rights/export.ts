/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Prisma } from '@prisma/client';
import { openRegistrationAnswerValue } from '@/lib/registration-answer-encryption';

import { claimSubjectLedger, subjectLedgerKey } from './alias';
import { exportSubjectCoverage, subjectCoverageContext } from './coverage';
import { emailMatchWhere } from './email-lookup';
import { phoneValueMatches, phoneMatchClauses } from './phone-lookup';
import { emailValueMatches } from './redact';
import type { DataSubjectTransactionalDb } from './subject';
import {
  findSubjectRegistrations,
  verifiedClerkIdsForSubject,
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
  T extends { email?: string | null; clerkUserId?: string | null; phone?: string | null },
>(
  rows: T[],
  subjectEmail: string,
  subjectClerkUserIds: ReadonlySet<string>,
  phones: readonly string[] = [],
): T[] {
  const emails = new Set(
    subjectEmailLookupValues(subjectEmail).map((e) => e.toLowerCase())
  );
  return rows.filter((row) => {
    if (row.email && emails.has(row.email.trim().toLowerCase())) return true;
    if (row.clerkUserId && subjectClerkUserIds.has(row.clerkUserId)) return true;
    return phoneValueMatches(row.phone, phones);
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
  db: DataSubjectTransactionalDb,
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
    // One MVCC snapshot covers ownership and every dependent read. A ticket
    // transfer cannot introduce the new owner's profile halfway through export.
    return await db.$transaction(async (tx) => {
      const phones = input.subjectPhone ? [input.subjectPhone] : [];
      const { registrations: discoveredRegistrations } = await findSubjectRegistrations(
        tx,
        subjectEmail, verifiedClerkIds, phones,
      );
      const clerkIdSet = new Set(verifiedClerkIds);
      const emails = subjectEmailLookupValues(subjectEmail);
      // An indexed email lookup can race with a transfer before the row read.
      // Only currently owned rows may seed dependent selectors or coverage.
      const registrations = filterExportRowsToSubject(discoveredRegistrations, subjectEmail, clerkIdSet, phones);
      const registrationIds = new Set(registrations.map((row) => row.id));
      const regExtra = registrationIds.size
        ? [{ registrationId: { in: [...registrationIds] } }]
        : [];
      const ownedRegistration = (value: unknown) =>
        typeof value === 'string' && registrationIds.has(value);
      const [scholarshipWhere, virtualWhere, orderWhere, seatWhere, cfpWhere, commWhere] =
        await Promise.all([
          emailMatchWhere(tx, 'ScholarshipApplication', ['email'], emails, await phoneMatchClauses(tx, 'ScholarshipApplication', phones)),
          emailMatchWhere(tx, 'VirtualRegistration', ['email'], emails, regExtra),
          emailMatchWhere(tx, 'TicketOrder', ['purchaserEmail', 'billingEmail'], emails),
          emailMatchWhere(tx, 'GroupSeat', ['inviteEmail'], emails),
          emailMatchWhere(
            tx,
            'CfpSubmission',
            ['email'],
            emails,
            verifiedClerkIds.length ? [{ clerkUserId: { in: verifiedClerkIds } }] : [],
          ),
          emailMatchWhere(tx, 'SpeakerComm', ['recipientEmail'], emails),
        ]);
      const readWhere = async <T>(
        where: Record<string, unknown> | null,
        findMany: (args: { where: Record<string, unknown> }) => Promise<T[]>,
      ): Promise<T[]> => (where ? findMany({ where }) : []);

      const [
        scholarshipApplications,
        virtualRegistrations,
        ticketOrders,
        groupSeats,
        cfpSubmissions,
        speakerComms,
        volunteerProfiles,
      ] = await Promise.all([
        readWhere(scholarshipWhere, (args) => tx.scholarshipApplication.findMany(args as never)).then(
          (rows) => rows.filter((row) => emailValueMatches(row.email, emails) || phoneValueMatches(row.phone, phones)),
        ),
        readWhere(virtualWhere, (args) => tx.virtualRegistration.findMany(args as never)).then((rows) =>
          rows.filter(
            (row) => emailValueMatches(row.email, emails) || ownedRegistration(row.registrationId),
          ),
        ),
        readWhere(orderWhere, (args) => tx.ticketOrder.findMany(args as never)).then((rows) =>
          rows.filter(
            (row) =>
              emailValueMatches(row.purchaserEmail, emails) ||
              emailValueMatches(row.billingEmail, emails),
          ).map((row) => Object.fromEntries(Object.entries(row).filter(([field]) => {
            if (field.startsWith('billing') || field === 'taxId') {
              return emailValueMatches(row.billingEmail, emails);
            }
            if (field.startsWith('purchaser')) return emailValueMatches(row.purchaserEmail, emails);
            return true;
          }))),
        ),
        readWhere(seatWhere, (args) => tx.groupSeat.findMany(args as never)).then((rows) =>
          rows.filter((row) => emailValueMatches(row.inviteEmail, emails)),
        ),
        readWhere(cfpWhere, (args) => tx.cfpSubmission.findMany(args as never)),
        readWhere(commWhere, (args) => tx.speakerComm.findMany(args as never)).then((rows) =>
          rows.filter((row) => emailValueMatches(row.recipientEmail, emails)),
        ),
        findSubjectVolunteerProfiles(tx, subjectEmail, input.subjectPhone ? [input.subjectPhone] : []),
      ]);
      const { grants: volunteerGrants, acceptances: volunteerAcceptances } =
        await findSubjectVolunteerEvidence(tx, volunteerProfiles);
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
      // Only currently owned CFP rows may seed dependent coverage.
      const scopedCfp = filterExportRowsToSubject(
        cfpSubmissions,
        subjectEmail,
        clerkIdSet
      );
      const coverage = await exportSubjectCoverage(
        tx,
        subjectCoverageContext({
          subjectEmail,
          clerkIds: verifiedClerkIds,
          phones: input.subjectPhone ? [input.subjectPhone] : [],
          // Own rows matched by the fixed email or verified Clerk id. Not linked ids.
          registrationIds: registrations.map((row) => row.id),
          cfpIds: scopedCfp.map((row) => row.id),
          volunteerIds: volunteerProfiles.map((row) => row.id),
        }),
      );
      const coverageCount = Object.values(coverage).reduce(
        (count, rows) => count + rows.length,
        0,
      );

      // Defense in depth: drop any row that does not match subject email or clerk id.
      const scopedRegs = withOpenedRegistrationAnswers(
        filterExportRowsToSubject(
          registrations,
          subjectEmail,
          clerkIdSet, phones,
        ).map((reg) => {
          const groupSeat = reg.groupSeat && emailValueMatches(reg.groupSeat.inviteEmail, emails) ? reg.groupSeat : null;
          if (!reg.ticketOrder) return { ...reg, groupSeat };
          const { purchaserEmail, ...orderDetails } = reg.ticketOrder;
          return {
            ...reg,
            groupSeat,
            ticketOrder: emailValueMatches(purchaserEmail, emails) ? reg.ticketOrder : orderDetails,
          };
        })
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
      await tx.dataSubjectRequest.update({
        where: { id: request.id },
        data: {
          status: 'COMPLETED',
          completedAt,
          notes: `Export completed: ${scopedRegs.length} registration(s), ${scholarshipApplications.length} scholarship app(s), ${virtualRegistrations.length} virtual reg(s), ${ticketOrders.length} order(s), ${cfpSubmissions.length} CFP submission(s), ${scopedVolunteerProfiles.length} volunteer profile(s), ${scopedVolunteerGrants.length} volunteer benefit grant(s), ${scopedVolunteerAcceptances.length} volunteer waiver acceptance(s).`,
          resultUrl: null,
        },
      });

      await tx.auditLog.create({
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
          speakerComms.length === 0 &&
          scopedVolunteerProfiles.length === 0 &&
          scopedVolunteerGrants.length === 0 &&
          scopedVolunteerAcceptances.length === 0 &&
          coverageCount === 0,
        bundle,
        json,
        csv,
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 });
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
