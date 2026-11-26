/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { discoverLedgerIds, rewriteDiscoveredLedger, subjectLedgerKey } from './alias';
import {
  harvestSubjectCoverage, pendingCoverageModels,
  subjectCoverageContext,
  writeHarvestedCoverage,
} from './coverage';
import { emailValueMatches } from './redact';
import type { DataSubjectTransactionalDb, EraseDataSubjectResult } from './subject';
import {
  REDACTED_NAME, REDACTED_VOLUNTEER_GRANT_TEXT,
  VolunteerWaiverErasureManualReviewError, anonymizeEmail, erasureWriteCount,
  groupByErasurePayload, isAnonymizedEmail,
  isRegistrationErased, isValidSubjectEmail,
  isVolunteerGrantTextRedacted, isVolunteerProfileErased, normalizeSubjectEmail,
  registrationErasureUpdate, subjectEmailLookupValues, mergeErasureResults, completeVerifiedErasure, runErasureTransaction,
  volunteerProfileErasureUpdate,
  writeErasureGroups,
} from './subject';
import {
  discoverTargets, pendingTargets, hasPendingOrderErasure,
  idsThen,
  subjectVolunteerOwnership,
  type VolunteerProfileRow,
} from './volunteers';

/**
 * ERASE / ANONYMIZE: redacts PII in place across the subject's records.
 * Idempotent: already-erased subjects complete successfully with no further
 * field changes (still records a COMPLETED request + audit note).
 *
 * Known limit: volunteer profiles stay one update per row. The erased alias
 * is `volunteerErasedAlias(subjectEmail, profile.id)`, so profiles cannot
 * share a payload. Every other subject write in this function is set-based.
 *
 * The write transaction reads by primary key only. Ownership is re-checked
 * in memory against the fixed identifier set.
 */
function ownedClerk(value: unknown, clerkIds: ReadonlySet<string>): boolean {
  return typeof value === 'string' && clerkIds.has(value);
}

function ownedRegistration(value: unknown, registrationIds: ReadonlySet<string>): boolean {
  return typeof value === 'string' && registrationIds.has(value);
}

export async function eraseDataSubject(
  db: DataSubjectTransactionalDb,
  input: {
    subjectEmail: string;
    requestedByClerkId: string | null;
    eventId?: string | null;
    /** Included only when the request itself supplies a phone. Never learned from a row. */
    subjectPhone?: string | null;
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
    // Discovery stays outside the write transaction. Ledger rewrites commit
    // with the subject writes; a later throw rolls them back and marks FAILED.
    let discovered = await discoverTargets(db, subjectEmail);
    const fixedClerkIds = discovered.clerkIds;
    if (discovered.acceptances.length > 0) throw new VolunteerWaiverErasureManualReviewError();
    const coverageContext = () => subjectCoverageContext({
      subjectEmail,
      clerkIds: fixedClerkIds,
      phones: input.subjectPhone ? [input.subjectPhone] : [],
      // Own rows matched by the fixed email or verified Clerk id. Not linked ids.
      registrationIds: discovered.registrationIds,
      cfpIds: discovered.cfpIds,
      volunteerIds: discovered.volunteerIds,
    });
    let harvest = await harvestSubjectCoverage(db, coverageContext());
    const ledgerIds = await discoverLedgerIds(db, subjectEmail);
    const emails = subjectEmailLookupValues(subjectEmail);
    const clerkIds = new Set(discovered.clerkIds);
    let total: EraseDataSubjectResult | undefined;
    let completionNotes = '';
    for (let pass = 1; pass <= 3; pass++) {
      let retainedRegistrationIds: string[] = [];
      const result = await runErasureTransaction(db, async (tx) => {
        await rewriteDiscoveredLedger(tx, subjectEmail, ledgerIds);
        const registrations = await idsThen(
          discovered.registrationIds,
          (args) => tx.registration.findMany({ where: args.where }),
          (row) => emailValueMatches(row.email, emails) || ownedClerk(row.clerkUserId, clerkIds),
        );
        retainedRegistrationIds = registrations.map((row) => row.id);
        const liveRegs = registrations.filter((r) => !isRegistrationErased(r));
        // Empty subject (never had data) is still a successful COMPLETED erasure
        // for the ledger; "alreadyErased" when every matched reg is already redacted.
        const allMatchedAlreadyErased =
          registrations.length > 0 && liveRegs.length === 0;
        const volunteerOwned = subjectVolunteerOwnership(subjectEmail);
        const volunteerProfiles = await idsThen<VolunteerProfileRow & { waiverAcceptances: { id: string }[] }>(
          discovered.volunteerIds,
          (args) => tx.volunteerProfile.findMany({
            where: args.where,
            include: { waiverAcceptances: { select: { id: true }, take: 1 } },
          }),
          volunteerOwned.owns,
        );
        // Recheck by harvested profile id within the serializable write boundary.
        // submitVolunteerApplication creates the profile and acceptance atomically
        // in its own serializable transaction; it never adds to an existing profile.
        if (volunteerProfiles.some((profile) => profile.waiverAcceptances.length > 0)) {
          throw new VolunteerWaiverErasureManualReviewError();
        }
        const ownedProfileIds = new Set(volunteerProfiles.map((profile) => profile.id));
        const volunteerGrants = await idsThen(
          discovered.grantIds,
          (args) => tx.volunteerBenefitGrant.findMany({ where: args.where }),
          (row) => ownedProfileIds.has(row.profileId),
        );
        let registrationsUpdated = 0;
        let scholarshipApplicationsUpdated = 0;
        let virtualRegistrationsUpdated = 0;
        let ticketOrdersUpdated = 0;
        let groupSeatsUpdated = 0;
        let cfpSubmissionsUpdated = 0;
        let retainedCfpIds: string[] = [];
        let speakerCommsUpdated = 0;
        let volunteerProfilesUpdated = 0;
        let volunteerBenefitGrantsUpdated = 0;
        {
          // Group by the payload of registrationErasureUpdate(current email).
          if (liveRegs.length > 0) {
            registrationsUpdated += await writeErasureGroups(
              (args) => tx.registration.updateMany(args),
              groupByErasurePayload(liveRegs, (reg) =>
                registrationErasureUpdate(reg.email)
              )
            );
          }
          const answerRegistrationIds = new Set(registrations.map((row) => row.id));
          const answerIds = discovered.answers
            .filter((answer) => answer.value !== '[redacted]' && answerRegistrationIds.has(answer.registrationId))
            .map((answer) => answer.id);
          if (answerIds.length > 0) {
            await tx.registrationAnswer.updateMany({
              where: { id: { in: answerIds } },
              data: { value: '[redacted]' },
            });
          }
          const scholarships = await idsThen(
            discovered.scholarshipIds,
            (args) => tx.scholarshipApplication.findMany({ where: args.where }),
            (row) => emailValueMatches(row.email, emails),
          );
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
          const ownedRegIds = new Set(registrations.map((row) => row.id));
          const virtuals = await idsThen(
            discovered.virtualIds,
            (args) => tx.virtualRegistration.findMany({ where: args.where }),
            (row) => emailValueMatches(row.email, emails) || ownedRegistration(row.registrationId, ownedRegIds),
          );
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
          const orders = await idsThen(
            discovered.orderIds,
            (args) => tx.ticketOrder.findMany({ where: args.where }),
            (row) =>
              emailValueMatches(row.purchaserEmail, emails) ||
              emailValueMatches(row.billingEmail, emails),
          );
          const liveOrders = orders.filter((order) => hasPendingOrderErasure(order, emails));
          ticketOrdersUpdated += await writeErasureGroups(
            (args) => tx.ticketOrder.updateMany(args),
            groupByErasurePayload(liveOrders, (order) => ({
              ...(emailValueMatches(order.purchaserEmail, emails) ? {
                purchaserFirstName: REDACTED_NAME,
                purchaserLastName: REDACTED_NAME,
                purchaserEmail: isAnonymizedEmail(order.purchaserEmail)
                  ? order.purchaserEmail
                  : anonymizeEmail(order.purchaserEmail),
              } : {}),
              ...(emailValueMatches(order.billingEmail, emails) ? {
                billingCompany: order.billingCompany ? REDACTED_NAME : order.billingCompany,
                billingContactName: REDACTED_NAME,
                billingEmail: isAnonymizedEmail(order.billingEmail)
                  ? order.billingEmail
                  : anonymizeEmail(order.billingEmail),
                billingAddress: '[redacted]',
                taxId: null,
              } : {}),
            }))
          );
          const seats = await idsThen(
            discovered.seatIds,
            (args) => tx.groupSeat.findMany({ where: args.where }),
            (row) => emailValueMatches(row.inviteEmail, emails),
          );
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
          const cfps = await idsThen(
            discovered.cfpIds,
            (args) => tx.cfpSubmission.findMany({ where: args.where }),
            (row) => emailValueMatches(row.email, emails) || ownedClerk(row.clerkUserId, clerkIds),
          );
          retainedCfpIds = cfps.map((row) => row.id);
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
          const comms = await idsThen(
            discovered.commIds,
            (args) => tx.speakerComm.findMany({ where: args.where }),
            (row) => emailValueMatches(row.recipientEmail, emails),
          );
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
        // Use parents rechecked by id in this transaction, before erasure clears their identifiers.
        const coverageUpdated = await writeHarvestedCoverage(tx, {
          ...harvest,
          anchors: {
            ...harvest.anchors,
            registration: retainedRegistrationIds,
            cfp: retainedCfpIds, volunteer: [...ownedProfileIds],
          },
        }, {
          clerkIds: fixedClerkIds,
          phones: input.subjectPhone ? [input.subjectPhone] : [],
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
          discovered.answers.every((answer) => answer.value === '[redacted]') &&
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
        completionNotes = `${
            noopSuccess
              ? 'Erasure completed (no matching records; no-op).'
              : alreadyErased
                ? 'Erasure completed (already anonymized; idempotent no-op).'
                : `Erasure completed: anonymized ${registrationsUpdated} registration(s), ${scholarshipApplicationsUpdated} scholarship app(s), ${virtualRegistrationsUpdated} virtual reg(s), ${ticketOrdersUpdated} order(s), ${cfpSubmissionsUpdated} CFP submission(s), ${volunteerProfilesUpdated} volunteer profile(s), ${volunteerBenefitGrantsUpdated} volunteer benefit grant(s).`
            }${coverageUpdated > 0 ? ` Coverage updated ${coverageUpdated} row(s).` : ''}`;
        await tx.dataSubjectRequest.update({
          where: { id: request.id },
          data: {
            status: 'PROCESSING',
            completedAt: null,
            notes: `Erasure pass ${pass} written; awaiting verification.`,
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
          status: 'COMPLETED' as const,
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
      });
      total = mergeErasureResults(total, result);
      // A committed id-only transaction cannot detect inserts outside its harvest.
      // Rediscover on the original person identifiers, never identifiers learned from rows.
      discovered = await discoverTargets(db, subjectEmail, fixedClerkIds, retainedRegistrationIds);
      if (discovered.acceptances.length > 0) throw new VolunteerWaiverErasureManualReviewError();
      harvest = await harvestSubjectCoverage(db, coverageContext(), { pendingOnly: true });
      const pending = pendingTargets(discovered, emails);
      const remaining = [
        ...Object.entries(pending).filter(([, ids]) => ids.length > 0).map(([model]) => model),
        ...pendingCoverageModels(harvest),
      ];
      if (remaining.length === 0) {
        // Completion is guarded by the empty post-commit discovery. Keep the receipt
        // transaction-bound; every preceding write pass committed its PROCESSING ledger.
        await completeVerifiedErasure(db, request.id, pass === 1 ? completionNotes :
          `Erasure completed after ${pass} passes; verification found no remaining data. Anonymized ${total.registrationsUpdated} registration(s); coverage updated ${total.coverageUpdated} row(s).`);
        return total;
      }
      if (pass === 3) throw new Error(`Erasure verification failed after 3 passes; remaining models: ${remaining.join(', ')}`);
      // Keep owned parent ids for dependent ownership checks; writes already skip
      // redacted parents. All mutations still use only ids from this discovery.
    }
    throw new Error('Erasure verification exhausted');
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
