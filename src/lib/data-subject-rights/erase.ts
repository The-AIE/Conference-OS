/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { claimSubjectLedger, subjectLedgerKey } from './alias';
import { eraseSubjectCoverage, subjectCoverageContext } from './coverage';
import type { DataSubjectDb, DataSubjectTransactionalDb, EraseDataSubjectResult } from './subject';
import {
  ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS, ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
  REDACTED_NAME, REDACTED_VOLUNTEER_GRANT_TEXT,
  VolunteerWaiverErasureManualReviewError, anonymizeEmail, erasureWriteCount,
  findSubjectRegistrations, groupByErasurePayload, isAnonymizedEmail,
  isRegistrationErased, isValidSubjectEmail, isVolunteerGrantTextRedacted,
  isVolunteerProfileErased, normalizeSubjectEmail, registrationErasureUpdate,
  subjectEmailLookupValues, volunteerProfileErasureUpdate, writeErasureGroups,
} from './subject';
import {
  findSubjectVolunteerEvidence,
  findSubjectVolunteerProfiles,
} from './volunteers';

const TX = {
  timeout: ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
  maxWait: ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
} as const;

async function modelTx<T>(
  db: DataSubjectTransactionalDb,
  model: string,
  work: (tx: DataSubjectDb) => Promise<T>,
): Promise<T> {
  try {
    return await db.$transaction(work, TX);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Erasure failed';
    if (detail.startsWith('Erasure failed at ')) throw error;
    throw new Error(`Erasure failed at ${model}: ${detail}`);
  }
}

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
  const ledgerKey = subjectLedgerKey(subjectEmail);
  await claimSubjectLedger(db, subjectEmail);

  const request = await db.dataSubjectRequest.create({
    data: {
      type: 'ERASURE',
      subjectEmail: ledgerKey,
      status: 'PROCESSING',
      requestedByClerkId: input.requestedByClerkId,
      eventId: input.eventId ?? null,
      notes: 'Erasure in progress',
    },
  });

  try {
    const { registrations } = await findSubjectRegistrations(db, subjectEmail);
    const emails = subjectEmailLookupValues(subjectEmail);
    const clerkIds = [
      ...new Set(
        registrations
          .map((reg) => reg.clerkUserId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ];
    const emailOr = emails.map((email) => ({
      email: { equals: email, mode: 'insensitive' as const },
    }));
    const liveRegs = registrations.filter((r) => !isRegistrationErased(r));
    const allMatchedAlreadyErased = registrations.length > 0 && liveRegs.length === 0;
    const volunteerProfiles = await findSubjectVolunteerProfiles(db, subjectEmail);
    const { grants: volunteerGrants, acceptances: volunteerAcceptances } =
      await findSubjectVolunteerEvidence(db, volunteerProfiles);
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
    let coveredCfpIds: string[] = [];

    await modelTx(db, 'Registration', async (tx) => {
      if (liveRegs.length === 0) return;
      registrationsUpdated += await writeErasureGroups(
        (args) => tx.registration.updateMany(args),
        groupByErasurePayload(liveRegs, (reg) => registrationErasureUpdate(reg.email)),
      );
      await tx.registrationAnswer.updateMany({
        where: { registrationId: { in: liveRegs.map((reg) => reg.id) } },
        data: { value: '[redacted]' },
      });
    });

    await modelTx(db, 'ScholarshipApplication', async (tx) => {
      const scholarships = await tx.scholarshipApplication.findMany({ where: { OR: emailOr } });
      const live = scholarships.filter(
        (row) =>
          !(
            row.firstName === REDACTED_NAME &&
            row.lastName === REDACTED_NAME &&
            isAnonymizedEmail(row.email) &&
            row.phone == null
          ),
      );
      scholarshipApplicationsUpdated += await writeErasureGroups(
        (args) => tx.scholarshipApplication.updateMany(args),
        groupByErasurePayload(live, (row) => ({
          firstName: REDACTED_NAME,
          lastName: REDACTED_NAME,
          email: isAnonymizedEmail(row.email) ? row.email : anonymizeEmail(row.email),
          phone: null,
          organization: null,
          linkedinUrl: null,
          xHandle: null,
          referredBy: null,
          categoryDetail: null,
          careerSituation: '[redacted]',
          whyAttending: '[redacted]',
        })),
      );
    });

    await modelTx(db, 'VirtualRegistration', async (tx) => {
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
      const live = virtuals.filter(
        (row) =>
          !(
            row.firstName === REDACTED_NAME &&
            row.lastName === REDACTED_NAME &&
            isAnonymizedEmail(row.email)
          ),
      );
      virtualRegistrationsUpdated += await writeErasureGroups(
        (args) => tx.virtualRegistration.updateMany(args),
        groupByErasurePayload(live, (row) => ({
          firstName: REDACTED_NAME,
          lastName: REDACTED_NAME,
          email: isAnonymizedEmail(row.email) ? row.email : anonymizeEmail(row.email),
          organization: null,
        })),
      );
    });

    await modelTx(db, 'TicketOrder', async (tx) => {
      const orders = await tx.ticketOrder.findMany({
        where: {
          OR: emails.flatMap((email) => [
            { purchaserEmail: { equals: email, mode: 'insensitive' as const } },
            { billingEmail: { equals: email, mode: 'insensitive' as const } },
          ]),
        },
      });
      const live = orders.filter((order) => {
        const purchaserDone =
          order.purchaserFirstName === REDACTED_NAME && isAnonymizedEmail(order.purchaserEmail);
        const billingDone =
          order.billingContactName === REDACTED_NAME && isAnonymizedEmail(order.billingEmail);
        return !(purchaserDone && billingDone);
      });
      ticketOrdersUpdated += await writeErasureGroups(
        (args) => tx.ticketOrder.updateMany(args),
        groupByErasurePayload(live, (order) => ({
          purchaserFirstName: REDACTED_NAME,
          purchaserLastName: REDACTED_NAME,
          purchaserEmail: isAnonymizedEmail(order.purchaserEmail)
            ? order.purchaserEmail
            : anonymizeEmail(order.purchaserEmail),
          billingCompany: order.billingCompany ? REDACTED_NAME : order.billingCompany,
          billingContactName: REDACTED_NAME,
          billingEmail: isAnonymizedEmail(order.billingEmail)
            ? order.billingEmail
            : anonymizeEmail(order.billingEmail),
          billingAddress: '[redacted]',
          taxId: null,
        })),
      );
    });

    await modelTx(db, 'GroupSeat', async (tx) => {
      const seats = await tx.groupSeat.findMany({
        where: {
          OR: emails.map((email) => ({
            inviteEmail: { equals: email, mode: 'insensitive' as const },
          })),
        },
      });
      const live = seats.filter(
        (seat) => seat.inviteEmail != null && !isAnonymizedEmail(seat.inviteEmail),
      );
      groupSeatsUpdated += await writeErasureGroups(
        (args) => tx.groupSeat.updateMany(args),
        groupByErasurePayload(live, (seat) => ({
          inviteEmail: anonymizeEmail(seat.inviteEmail as string),
        })),
      );
    });

    await modelTx(db, 'CfpSubmission', async (tx) => {
      const cfps = await tx.cfpSubmission.findMany({
        where: {
          OR: [
            ...emailOr,
            ...(clerkIds.length ? [{ clerkUserId: { in: clerkIds } }] : []),
          ],
        },
      });
      coveredCfpIds = cfps.map((row) => row.id);
      const live = cfps.filter(
        (row) =>
          !(
            row.firstName === REDACTED_NAME &&
            row.lastName === REDACTED_NAME &&
            isAnonymizedEmail(row.email)
          ),
      );
      cfpSubmissionsUpdated += await writeErasureGroups(
        (args) => tx.cfpSubmission.updateMany(args),
        groupByErasurePayload(live, (row) => ({
          firstName: REDACTED_NAME,
          lastName: REDACTED_NAME,
          email: isAnonymizedEmail(row.email) ? row.email : anonymizeEmail(row.email),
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
        })),
      );
    });

    await modelTx(db, 'SpeakerComm', async (tx) => {
      const comms = await tx.speakerComm.findMany({
        where: {
          OR: emails.map((email) => ({
            recipientEmail: { equals: email, mode: 'insensitive' as const },
          })),
        },
      });
      const live = comms.filter(
        (row) =>
          !(row.recipientName === REDACTED_NAME && isAnonymizedEmail(row.recipientEmail)),
      );
      speakerCommsUpdated += await writeErasureGroups(
        (args) => tx.speakerComm.updateMany(args),
        groupByErasurePayload(live, (row) => ({
          recipientName: REDACTED_NAME,
          recipientEmail: isAnonymizedEmail(row.recipientEmail)
            ? row.recipientEmail
            : anonymizeEmail(row.recipientEmail),
          body: '[redacted]',
          subject: row.subject ? '[redacted]' : row.subject,
        })),
      );
    });

    await modelTx(db, 'VolunteerProfile', async (tx) => {
      for (const profile of volunteerProfiles) {
        if (isVolunteerProfileErased(profile)) continue;
        await tx.volunteerProfile.update({
          where: { id: profile.id },
          data: volunteerProfileErasureUpdate(subjectEmail, {
            id: profile.id,
            email: profile.email,
          }),
        });
        volunteerProfilesUpdated += 1;
      }
    });

    await modelTx(db, 'VolunteerBenefitGrant', async (tx) => {
      const grantsToRedact = volunteerGrants.filter((grant) => !isVolunteerGrantTextRedacted(grant));
      if (grantsToRedact.length === 0) return;
      const redacted = await tx.volunteerBenefitGrant.updateMany({
        where: { id: { in: grantsToRedact.map((grant) => grant.id) } },
        data: {
          labelSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
          conditionsSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
        },
      });
      volunteerBenefitGrantsUpdated += erasureWriteCount(redacted);
    });

    if (coveredCfpIds.length === 0) {
      const cfpRows = await db.cfpSubmission.findMany({
        where: {
          OR: [
            ...emailOr,
            ...(clerkIds.length ? [{ clerkUserId: { in: clerkIds } }] : []),
          ],
        },
      });
      coveredCfpIds = cfpRows.map((row) => row.id);
    }
    const coverageUpdated = await eraseSubjectCoverage(
      db,
      subjectCoverageContext({
        subjectEmail,
        registrations,
        cfpIds: coveredCfpIds,
        volunteerProfiles,
        clerkIds,
      }),
      {
        aroundWrite: (model, write) => modelTx(db, model, (tx) => write(tx)),
      },
    );

    const volunteerWrites = volunteerProfilesUpdated + volunteerBenefitGrantsUpdated;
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
    const coverageQuiet = coverageUpdated === 0;
    const noopSuccess =
      registrations.length === 0 &&
      volunteersAbsent &&
      registrationSideQuiet &&
      volunteerWrites === 0 &&
      coverageQuiet;
    const alreadyErased =
      coverageQuiet &&
      (noopSuccess ||
        (volunteerWrites === 0 &&
          registrationSideQuiet &&
          (volunteersAbsent || volunteersAlreadyErased) &&
          (allMatchedAlreadyErased ||
            volunteersAlreadyErased ||
            isAnonymizedEmail(subjectEmail) ||
            registrations.some((r) => isRegistrationErased(r)))));
    const notes = noopSuccess
      ? 'Erasure completed (no matching records; no-op).'
      : alreadyErased
        ? 'Erasure completed (already anonymized; idempotent no-op).'
        : `Erasure completed: anonymized ${registrationsUpdated} registration(s), ${scholarshipApplicationsUpdated} scholarship app(s), ${virtualRegistrationsUpdated} virtual reg(s), ${ticketOrdersUpdated} order(s), ${cfpSubmissionsUpdated} CFP submission(s), ${volunteerProfilesUpdated} volunteer profile(s), ${volunteerBenefitGrantsUpdated} volunteer benefit grant(s).`;

    await modelTx(db, 'DataSubjectRequest', async (tx) => {
      await tx.dataSubjectRequest.update({
        where: { id: request.id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          notes:
            coverageUpdated > 0 ? `${notes} Coverage updated ${coverageUpdated} row(s).` : notes,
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
            subjectEmail: ledgerKey,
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
      coverageUpdated,
      anonymizedEmail,
    };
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
