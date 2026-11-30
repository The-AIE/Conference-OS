/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { erasureKeyBytes } from './alias';
import { createErasureRequest, assertErasureClaim } from './requests';
import { ERASURE_PROCESS_ACTION, processReceipt, processActor } from './receipts';
import { Prisma } from '@prisma/client';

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
  findSubjectVolunteerEvidence,
  findSubjectVolunteerProfiles,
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

  erasureKeyBytes();
  const anonymizedEmail = isAnonymizedEmail(subjectEmail) ? subjectEmail : anonymizeEmail(subjectEmail);
  const actorId = processActor(input.requestedByClerkId);
  const request = await createErasureRequest(db, { ...input, subjectEmail });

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
        await assertErasureClaim(tx, request);
        const { registrations } = await findSubjectRegistrations(tx, subjectEmail, request.verifiedClerkIds);
        let unverifiedAccountRowsRetained = registrations.some(row => row.clerkUserId && !request.verifiedClerkIds.includes(row.clerkUserId));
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

        // Discover each table's live matches even when every registration is erased.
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
          // Each mailbox owns only its side, matching the P2 TicketOrder policy.
          const liveOrders = orders.map((order) => ({
            ...order,
            purchaserMatches: emails.includes(normalizeSubjectEmail(order.purchaserEmail)),
            billingMatches: emails.includes(normalizeSubjectEmail(order.billingEmail)),
          })).filter((order) => {
            const purchaserDone =
              order.purchaserFirstName === REDACTED_NAME &&
              isAnonymizedEmail(order.purchaserEmail);
            const billingDone =
              order.billingContactName === REDACTED_NAME &&
              isAnonymizedEmail(order.billingEmail);
            return (order.purchaserMatches && !purchaserDone) || (order.billingMatches && !billingDone);
          });
          ticketOrdersUpdated += await writeErasureGroups(
            (args) => tx.ticketOrder.updateMany(args),
            groupByErasurePayload(liveOrders, (order) => ({
              purchaserFirstName: order.purchaserMatches ? REDACTED_NAME : order.purchaserFirstName,
              purchaserLastName: order.purchaserMatches ? REDACTED_NAME : order.purchaserLastName,
              purchaserEmail: !order.purchaserMatches || isAnonymizedEmail(order.purchaserEmail)
                ? order.purchaserEmail
                : anonymizeEmail(order.purchaserEmail),
              billingCompany: order.billingMatches && order.billingCompany
                ? REDACTED_NAME
                : order.billingCompany,
              billingContactName: order.billingMatches ? REDACTED_NAME : order.billingContactName,
              billingEmail: !order.billingMatches || isAnonymizedEmail(order.billingEmail)
                ? order.billingEmail
                : anonymizeEmail(order.billingEmail),
              billingAddress: order.billingMatches ? '[redacted]' : order.billingAddress,
              taxId: order.billingMatches ? null : order.taxId,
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

          const clerkUserIds = request.verifiedClerkIds;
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
          unverifiedAccountRowsRetained ||= cfps.some(row => row.clerkUserId && !request.verifiedClerkIds.includes(row.clerkUserId));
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

        const reason = unverifiedAccountRowsRetained
          ? request.accountClaimRefusalReason
            ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' as const
            : 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' as const
          : request.accountClaimRefusalReason;
        const completedAt = new Date();
        await tx.dataSubjectRequest.update({
          where: { id: request.id, status: 'PROCESSING', activeErasureKey: request.activeErasureKey },
          data: {
            activeErasureKey: null,
            status: 'COMPLETED',
            completedAt,
            notes: reason === 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED'
              ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope.'
              : reason === 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY'
                ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: The identity provider returned an unsupported account identifier for the submitted address; erasing rows keyed to that identifier requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. Check whether any retained rows belong to a different linked account with a supported identifier. If so, submit the erasure as the operator for an accepted, verified mailbox of that account. If no mailbox is verified, ask the subject to verify one first; if this screen accepts none of its verified mailboxes, stop and escalate.'
                : reason === 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' ? 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: the identity provider returned an unsupported account identifier; account-wide erasure requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure.' : (noopSuccess
              ? 'Erasure completed (no matching records; no-op).'
              : alreadyErased
                ? 'Erasure completed (already anonymized; idempotent no-op).'
                : `Erasure completed: anonymized ${registrationsUpdated} registration(s), ${scholarshipApplicationsUpdated} scholarship app(s), ${virtualRegistrationsUpdated} virtual reg(s), ${ticketOrdersUpdated} order(s), ${cfpSubmissionsUpdated} CFP submission(s), ${volunteerProfilesUpdated} volunteer profile(s), ${volunteerBenefitGrantsUpdated} volunteer benefit grant(s).`),
          },
        });

        await tx.auditLog.create({
          data: {
            actorType: 'HUMAN',
            actorId,
            action: ERASURE_PROCESS_ACTION,
            entityType: 'DataSubjectRequest',
            entityId: request.id,
            diff: processReceipt({
              subjectEmail, requestId: request.id, status: 'COMPLETED', reason,
              counts: {
                registrationsUpdated,
                scholarshipApplicationsUpdated,
                virtualRegistrationsUpdated,
                ticketOrdersUpdated,
                groupSeatsUpdated,
                cfpSubmissionsUpdated,
                speakerCommsUpdated,
                volunteerProfilesUpdated,
                volunteerBenefitGrantsUpdated,
              },
            }),
          },
        });

        return {
          requestId: request.id,
          status: 'COMPLETED',
          reason,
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
    await db.dataSubjectRequest.updateMany({
      where: { id: request.id, status: 'PROCESSING', activeErasureKey: request.activeErasureKey },
      data: {
        activeErasureKey: null,
        status: 'FAILED',
        notes: err instanceof VolunteerWaiverErasureManualReviewError ? 'Volunteer waiver acceptance requires manual review before erasure' : 'ERASURE_FAILED',
        completedAt: new Date(),
      },
    });
    throw err;
  }
}
