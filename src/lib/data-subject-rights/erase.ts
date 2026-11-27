/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Prisma } from '@prisma/client';

import { discoverLedgerIds, rewriteDiscoveredLedger, subjectLedgerKey } from './alias';
import {
  harvestSubjectCoverage, pendingCoverageModels,
  subjectCoverageContext,
  writeHarvestedCoverage,
} from './coverage';
import { createErasureRequest } from './requests';
import { PRIMARY_ERASURE_DATA as payload } from './erasure-data';
import { phoneValueMatches } from './phone-lookup';
import { emailValueMatches } from './redact';
import type { DataSubjectTransactionalDb, EraseDataSubjectResult } from './subject';
import {
  VolunteerWaiverErasureManualReviewError, anonymizeEmail, erasureWriteCount, erasureDataChanges,
  groupByErasurePayload, isAnonymizedEmail,
  isRegistrationErased, isValidSubjectEmail,
  isVolunteerGrantTextRedacted, isVolunteerProfileErased, normalizeSubjectEmail,
  subjectEmailLookupValues, mergeErasureResults, completeVerifiedErasure, runErasureTransaction,
  writeErasureGroups, assertErasureClaim, ErasureClaimRetiredError,
  ERASE_DATA_SUBJECT_TX_TIMEOUT_MS, ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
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
  const request = await createErasureRequest(db, { ...input, subjectEmail });
  try {
    // Discovery stays outside the write transaction. Ledger rewrites commit
    // with each subject write pass. A throw rolls back that pass; failed
    // post-commit verification marks FAILED without undoing earlier passes.
    const phones = input.subjectPhone ? [input.subjectPhone] : [];
    let discovered = await discoverTargets(db, subjectEmail, undefined, [], phones);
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
    let ledgerIds = await discoverLedgerIds(db, subjectEmail);
    const emails = subjectEmailLookupValues(subjectEmail);
    const clerkIds = new Set(discovered.clerkIds);
    let total: EraseDataSubjectResult | undefined;
    let completionNotes = '';
    let retainedRegistrationIds: string[] = [];
    for (let pass = 1; pass <= 3; pass++) {
      const result = await runErasureTransaction(db, async (tx) => {
        await assertErasureClaim(tx, request.id, ledgerKey);
        await rewriteDiscoveredLedger(tx, subjectEmail, ledgerIds);
        const registrations = await idsThen(
          discovered.registrationIds,
          (args) => tx.registration.findMany({ where: args.where }),
          (row) => emailValueMatches(row.email, emails) || ownedClerk(row.clerkUserId, clerkIds) || phoneValueMatches(row.phone, phones),
        );
        retainedRegistrationIds = [...new Set([...retainedRegistrationIds, ...registrations.map((row) => row.id)])];
        const liveRegs = registrations.filter((r) => !isRegistrationErased(r));
        // Empty subject (never had data) is still a successful COMPLETED erasure
        // for the ledger; "alreadyErased" when every matched reg is already redacted.
        const allMatchedAlreadyErased =
          registrations.length > 0 && liveRegs.length === 0;
        const volunteerOwned = subjectVolunteerOwnership(subjectEmail, phones);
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
          // Phone matches use a subject alias so email-only reruns can repair residual data.
          if (liveRegs.length > 0) {
            registrationsUpdated += await writeErasureGroups(
              (args) => tx.registration.updateMany(args),
              groupByErasurePayload(liveRegs, (reg) =>
                payload.Registration(reg, phoneValueMatches(reg.phone, phones) ? subjectEmail : reg.email)
              )
            );
          }
          const answerRegistrationIds = new Set(registrations.map((row) => row.id));
          const answerIds = discovered.answers
            .filter((answer) => erasureDataChanges(answer, payload.RegistrationAnswer()) && answerRegistrationIds.has(answer.registrationId))
            .map((answer) => answer.id);
          if (answerIds.length > 0) {
            await tx.registrationAnswer.updateMany({
              where: { id: { in: answerIds } },
              data: payload.RegistrationAnswer(),
            });
          }
          const scholarships = await idsThen(
            discovered.scholarshipIds,
            (args) => tx.scholarshipApplication.findMany({ where: args.where }),
            (row) => emailValueMatches(row.email, emails) || phoneValueMatches(row.phone, phones),
          );
          const liveScholarships = scholarships.filter((row) => erasureDataChanges(row, payload.ScholarshipApplication(row)));
          scholarshipApplicationsUpdated += await writeErasureGroups(
            (args) => tx.scholarshipApplication.updateMany(args),
            groupByErasurePayload(liveScholarships, (row) => payload.ScholarshipApplication(row, subjectEmail))
          );
          const virtuals = await idsThen(
            discovered.virtualIds,
            (args) => tx.virtualRegistration.findMany({ where: args.where }),
            (row) => emailValueMatches(row.email, emails),
          );
          const liveVirtuals = virtuals.filter((row) => erasureDataChanges(row, payload.VirtualRegistration(row)));
          virtualRegistrationsUpdated += await writeErasureGroups(
            (args) => tx.virtualRegistration.updateMany(args),
            groupByErasurePayload(liveVirtuals, payload.VirtualRegistration)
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
            groupByErasurePayload(liveOrders, (order) => payload.TicketOrder(order, emails))
          );
          const seats = await idsThen(
            discovered.seatIds,
            (args) => tx.groupSeat.findMany({ where: args.where }),
            (row) => emailValueMatches(row.inviteEmail, emails),
          );
          const liveSeats = seats.filter((row) => erasureDataChanges(row, payload.GroupSeat(row, emails)));
          groupSeatsUpdated += await writeErasureGroups(
            (args) => tx.groupSeat.updateMany(args),
            groupByErasurePayload(liveSeats, (seat) => payload.GroupSeat(seat, emails))
          );
          const cfps = await idsThen(
            discovered.cfpIds,
            (args) => tx.cfpSubmission.findMany({ where: args.where }),
            (row) => emailValueMatches(row.email, emails) || ownedClerk(row.clerkUserId, clerkIds),
          );
          retainedCfpIds = cfps.map((row) => row.id);
          const liveCfps = cfps.filter((row) => erasureDataChanges(row, payload.CfpSubmission(row)));
          cfpSubmissionsUpdated += await writeErasureGroups(
            (args) => tx.cfpSubmission.updateMany(args),
            groupByErasurePayload(liveCfps, payload.CfpSubmission)
          );
          const comms = await idsThen(
            discovered.commIds,
            (args) => tx.speakerComm.findMany({ where: args.where }),
            (row) => emailValueMatches(row.recipientEmail, emails),
          );
          const liveComms = comms.filter((row) => erasureDataChanges(row, payload.SpeakerComm(row)));
          speakerCommsUpdated += await writeErasureGroups(
            (args) => tx.speakerComm.updateMany(args),
            groupByErasurePayload(liveComms, payload.SpeakerComm)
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
              data: payload.VolunteerProfile(profile, subjectEmail),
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
            data: payload.VolunteerBenefitGrant(),
          });
          volunteerBenefitGrantsUpdated += erasureWriteCount(redacted);
        }
        // Use parents rechecked by id in this transaction, before erasure clears their identifiers.
        const coverageUpdated = await writeHarvestedCoverage(tx, {
          ...harvest,
          anchors: {
            ...harvest.anchors,
            registration: registrations.map((row) => row.id),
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
          discovered.answers.every((answer) => !erasureDataChanges(answer, payload.RegistrationAnswer())) &&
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
      // All verification reads describe one post-commit snapshot. No writes run
      // in this transaction; subsequent passes use its freshly harvested ids.
      const observation = await db.$transaction(async (tx) => {
        const targets = await discoverTargets(tx, subjectEmail, fixedClerkIds, retainedRegistrationIds, phones);
        if (targets.acceptances.length > 0) throw new VolunteerWaiverErasureManualReviewError();
        const coverage = await harvestSubjectCoverage(tx, subjectCoverageContext({
          subjectEmail, clerkIds: fixedClerkIds, phones,
          registrationIds: targets.registrationIds, cfpIds: targets.cfpIds, volunteerIds: targets.volunteerIds,
        }), { pendingOnly: true });
        const ids = await discoverLedgerIds(tx, subjectEmail);
        const ledger = ids.length ? await tx.dataSubjectRequest.findMany({ where: { id: { in: ids } } }) : [];
        const pending = pendingTargets(targets, emails);
        return { targets, coverage, ids, remaining: [
          ...Object.entries(pending).filter(([, ids]) => ids.length > 0).map(([model]) => model),
          ...pendingCoverageModels(coverage),
          ...(ledger.some((row) => normalizeSubjectEmail(row.subjectEmail) === subjectEmail) ? ['DataSubjectRequest'] : []),
        ] };
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: ERASE_DATA_SUBJECT_TX_TIMEOUT_MS, maxWait: ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
      });
      discovered = observation.targets;
      harvest = observation.coverage;
      ledgerIds = observation.ids;
      const remaining = observation.remaining;
      if (remaining.length === 0) {
        // Completion is guarded by the empty post-commit discovery. Keep the receipt
        // transaction-bound; every preceding write pass committed its PROCESSING ledger.
        await completeVerifiedErasure(db, request.id, ledgerKey, pass === 1 ? completionNotes :
          `Erasure completed after ${pass} passes; verification found no remaining data. Anonymized ${total.registrationsUpdated} registration(s); coverage updated ${total.coverageUpdated} row(s).`);
        return total;
      }
      if (pass === 3) throw new Error(`Erasure verification failed after 3 passes; remaining models: ${remaining.join(', ')}`);
      // Keep owned parent ids for dependent ownership checks; writes already skip
      // redacted parents. All mutations still use only ids from this discovery.
    }
    throw new Error('Erasure verification exhausted');
  } catch (err) {
    if (err instanceof ErasureClaimRetiredError) throw err;
    await db.dataSubjectRequest.update({
      where: { id: request.id },
      data: {
        status: 'FAILED',
        activeErasureKey: null,
        notes: err instanceof Error ? err.message : 'Erasure failed',
        completedAt: new Date(),
      },
    });
    throw err;
  }
}
