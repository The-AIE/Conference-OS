/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Prisma } from '@prisma/client';

import { claimSubjectLedger, subjectLedgerKey } from './alias';
import {
  harvestSubjectCoverage,
  subjectCoverageContext,
  writeHarvestedCoverage,
} from './coverage';
import type { DataSubjectTransactionalDb, EraseDataSubjectResult } from './subject';
import {
  ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS, ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
  ERASE_SERIALIZABLE_ATTEMPTS, REDACTED_NAME, REDACTED_VOLUNTEER_GRANT_TEXT,
  VolunteerWaiverErasureManualReviewError, anonymizeEmail, erasureWriteCount,
  findSubjectRegistrations, groupByErasurePayload, isAnonymizedEmail,
  isRegistrationErased, isSerializationConflict, isValidSubjectEmail,
  isVolunteerGrantTextRedacted, isVolunteerProfileErased, normalizeSubjectEmail,
  registrationErasureUpdate, subjectEmailLookupValues, volunteerProfileErasureUpdate,
  writeErasureGroups,
} from './subject';
import {
  discoverTargets,
  findSubjectVolunteerEvidence,
  findSubjectVolunteerProfiles,
  idsThen,
} from './volunteers';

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
    // Discovery is read-only and outside this transaction. Writes, the
    // COMPLETED receipt, and the audit row commit together. A timeout or
    // later throw rolls the batch back; the catch marks the request FAILED.
    const discovered = await discoverTargets(db, subjectEmail);
    if (discovered.acceptances.length > 0) throw new VolunteerWaiverErasureManualReviewError();
    const harvest = await harvestSubjectCoverage(db, subjectCoverageContext({
      subjectEmail,
      registrations: discovered.registrations,
      cfpIds: discovered.cfpIds,
      volunteerProfiles: discovered.profiles,
      clerkIds: discovered.clerkIds,
    }));
    for (let attempt = 1; attempt <= ERASE_SERIALIZABLE_ATTEMPTS; attempt++) {
      try {
        return await db.$transaction(
      async (tx) => {
        const { registrations: matchedRegs } = await findSubjectRegistrations(tx, subjectEmail);
        const registrations = await idsThen(
          discovered.registrationIds,
          (args) => tx.registration.findMany(args),
          matchedRegs,
        );
        const emails = subjectEmailLookupValues(subjectEmail);
        const emailOr = emails.map((email) => ({
          email: { equals: email, mode: 'insensitive' as const },
        }));
        const liveRegs = registrations.filter((r) => !isRegistrationErased(r));
        // Empty subject (never had data) is still a successful COMPLETED erasure
        // for the ledger; "alreadyErased" when every matched reg is already redacted.
        const allMatchedAlreadyErased =
          registrations.length > 0 && liveRegs.length === 0;
        const volunteerProfiles = await idsThen(
          discovered.volunteerIds,
          (args) => tx.volunteerProfile.findMany(args),
          await findSubjectVolunteerProfiles(tx, subjectEmail),
        );
        const { grants: foundGrants, acceptances: volunteerAcceptances } =
          await findSubjectVolunteerEvidence(tx, volunteerProfiles);
        const volunteerGrants = await idsThen(
          discovered.grantIds,
          (args) => tx.volunteerBenefitGrant.findMany(args),
          foundGrants,
        );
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
        let coveredCfpIds = discovered.cfpIds;
        {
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
          const scholarships = await idsThen(discovered.scholarshipIds, (args) => tx.scholarshipApplication.findMany(args), await tx.scholarshipApplication.findMany({
            where: { OR: emailOr },
          }));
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
          const virtuals = await idsThen(discovered.virtualIds, (args) => tx.virtualRegistration.findMany(args), await tx.virtualRegistration.findMany({
            where: {
              OR: [
                ...emailOr,
                ...(registrations.length
                  ? [{ registrationId: { in: registrations.map((r) => r.id) } }]
                  : []),
              ],
            },
          }));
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
          const orders = await idsThen(discovered.orderIds, (args) => tx.ticketOrder.findMany(args), await tx.ticketOrder.findMany({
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
          }));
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
          const seats = await idsThen(discovered.seatIds, (args) => tx.groupSeat.findMany(args), await tx.groupSeat.findMany({
            where: {
              OR: emails.map((email) => ({
                inviteEmail: { equals: email, mode: 'insensitive' as const },
              })),
            },
          }));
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
          const cfps = await idsThen(discovered.cfpIds, (args) => tx.cfpSubmission.findMany(args), await tx.cfpSubmission.findMany({
            where: {
              OR: [
                ...emailOr,
                ...(clerkUserIds.length
                  ? [{ clerkUserId: { in: clerkUserIds } }]
                  : []),
              ],
            },
          }));
          coveredCfpIds = cfps.map((row) => row.id);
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
          const comms = await idsThen(discovered.commIds, (args) => tx.speakerComm.findMany(args), await tx.speakerComm.findMany({
            where: {
              OR: emails.map((email) => ({
                recipientEmail: {
                  equals: email,
                  mode: 'insensitive' as const,
                },
              })),
            },
          }));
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
        const coverageUpdated = await writeHarvestedCoverage(tx, harvest, {
          registrationIds: registrations.map((row) => row.id),
          clerkIds: registrations.flatMap((row) => (row.clerkUserId ? [row.clerkUserId] : [])),
          cfpIds: coveredCfpIds,
          volunteerIds: volunteerProfiles.map((row) => row.id),
          emails: subjectEmailLookupValues(subjectEmail),
        });
        const coverageQuiet = coverageUpdated === 0;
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
        const completedAt = new Date();
        await tx.dataSubjectRequest.update({
          where: { id: request.id },
          data: {
            status: 'COMPLETED',
            completedAt,
            notes: `${
              noopSuccess
              ? 'Erasure completed (no matching records; no-op).'
              : alreadyErased
                ? 'Erasure completed (already anonymized; idempotent no-op).'
                : `Erasure completed: anonymized ${registrationsUpdated} registration(s), ${scholarshipApplicationsUpdated} scholarship app(s), ${virtualRegistrationsUpdated} virtual reg(s), ${ticketOrdersUpdated} order(s), ${cfpSubmissionsUpdated} CFP submission(s), ${volunteerProfilesUpdated} volunteer profile(s), ${volunteerBenefitGrantsUpdated} volunteer benefit grant(s).`
            }${coverageUpdated > 0 ? ` Coverage updated ${coverageUpdated} row(s).` : ''}`,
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
        await new Promise((resolve) => setTimeout(resolve, attempt === 1 ? 20 : 40));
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
