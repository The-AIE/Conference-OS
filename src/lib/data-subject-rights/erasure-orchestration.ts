/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { erasureKeyBytes, COPIED_IDENTITY_RETENTION_NOTE } from './alias';
import { createErasureRequest, completeErasureRequest, failErasureRequest } from './requests';
import { processReceipt } from './receipts';
import { subjectCoverageContext } from './coverage';
import { subjectPhoneDigits } from './phone-lookup';
import { discoverErasure } from './erasure-discovery';
import { executeErasurePass } from './erasure-pass';
import { verifyErasure } from './erasure-verification';
import { anonymizeEmail, isAnonymizedEmail, isValidSubjectEmail, normalizeSubjectEmail, VolunteerWaiverErasureManualReviewError,
  type DataSubjectTransactionalDb, type EraseDataSubjectResult } from './subject';

/** Each confirmation freshly verifies catalog data, including already-erased parents. */
export async function eraseDataSubject(db: DataSubjectTransactionalDb, input: {
  subjectEmail: string; requestedByClerkId: string | null; eventId?: string | null; confirm: true; subjectPhone?: string;
}): Promise<EraseDataSubjectResult> {
  if (input.confirm !== true) throw new Error('Erasure requires explicit confirmation');
  const subjectEmail = normalizeSubjectEmail(input.subjectEmail);
  if (!isValidSubjectEmail(subjectEmail)) throw new Error('Invalid subject email');
  if (input.subjectPhone !== undefined && !subjectPhoneDigits(input.subjectPhone)) throw new Error('Invalid subject phone');
  erasureKeyBytes();
  let request: Awaited<ReturnType<typeof createErasureRequest>>;
  try { request = await createErasureRequest(db, { ...input, subjectEmail }); }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2028') throw new Error('ERASURE_TRANSACTION_TIMEOUT');
    const safe = ['An erasure request is already processing for this subject', 'Invalid process operator identifier', 'Invalid verified subject ownership', 'Ambiguous verified subject ownership'];
    throw new Error(error instanceof Error && safe.includes(error.message) ? error.message : 'ERASURE_FAILED');
  }
  const subject = subjectCoverageContext({ subjectEmail, clerkIds: request.verifiedClerkIds, phones: input.subjectPhone ? [input.subjectPhone] : [] });
  const counts: Record<string, number> = {};
  const passReceiptIds: string[] = [];
  let copiedIdentityRetained = false;
  let rowsUpdated = 0, unverifiedAccountRowsRetained = false, phoneOnlyRowsRetained = false, passCommitted = false;
  try {
    let observation = await discoverErasure(db, subject);
    for (let pass = 1; pass <= 3; pass++) {
      copiedIdentityRetained ||= observation.copiedIdentityRetained === true;
      const committed = await executeErasurePass(db, observation, request, { pass });
      passCommitted = true;
      passReceiptIds.push(committed.receiptId);
      phoneOnlyRowsRetained ||= committed.reason === "PHONE_ONLY_ROWS_RETAINED";
      rowsUpdated += committed.rowsUpdated;
      unverifiedAccountRowsRetained ||= committed.unverifiedAccountRowsRetained;
      for (const [model, count] of Object.entries(committed.counts)) counts[model] = (counts[model] ?? 0) + count;
      const verification = await verifyErasure(db, subject, committed.retained, request, passReceiptIds);
      if (verification.pending) { observation = verification.observation; continue; }
      phoneOnlyRowsRetained ||= verification.observation.phoneOnlyRetained === true;
      copiedIdentityRetained ||= verification.observation.copiedIdentityRetained === true;
      unverifiedAccountRowsRetained ||= verification.unverifiedAccountRowsRetained;
        const accountReason = unverifiedAccountRowsRetained
          ? request.accountClaimRefusalReason
            ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' as const
            : 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' as const
          : request.accountClaimRefusalReason;
      const reason = phoneOnlyRowsRetained
        ? accountReason === 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' ? 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' as const
          : accountReason === 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' ? 'PHONE_ONLY_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' as const
            : accountReason ? 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' as const
              : 'PHONE_ONLY_ROWS_RETAINED' as const
        : accountReason;
      const result: EraseDataSubjectResult = {
        requestId: request.id, status: 'COMPLETED', reason: copiedIdentityRetained ? reason ? `${reason}; COPIED_IDENTITY_ROWS_RETAINED` : "COPIED_IDENTITY_ROWS_RETAINED" : reason, alreadyErased: rowsUpdated === 0,
        registrationsUpdated: counts.Registration ?? 0, scholarshipApplicationsUpdated: counts.ScholarshipApplication ?? 0,
        virtualRegistrationsUpdated: counts.VirtualRegistration ?? 0, ticketOrdersUpdated: counts.TicketOrder ?? 0,
        groupSeatsUpdated: counts.GroupSeat ?? 0, cfpSubmissionsUpdated: counts.CfpSubmission ?? 0,
        speakerCommsUpdated: counts.SpeakerComm ?? 0, volunteerProfilesUpdated: counts.VolunteerProfile ?? 0,
        volunteerBenefitGrantsUpdated: counts.VolunteerBenefitGrant ?? 0,
        anonymizedEmail: isAnonymizedEmail(subjectEmail) ? subjectEmail : anonymizeEmail(subjectEmail),
      };
      const notes = reason === 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' ? "PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: This erasure observed an address-matched registration or CFP submission linked to an account not verified for this request. Address-matched data was erased. Account-keyed rows under other addresses, if any, were outside this erasure's scope. Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope."
        : reason === 'PHONE_ONLY_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' ? 'PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: the identity provider returned an unsupported account identifier; account-wide erasure requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure.'
        : reason === 'PHONE_ONLY_ROWS_RETAINED; UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' ? 'PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: The identity provider returned an unsupported account identifier for the submitted address; erasing rows keyed to that identifier requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. Check whether any retained rows belong to a different linked account with a supported identifier. If so, submit the erasure as the operator for an accepted, verified mailbox of that account. If no mailbox is verified, ask the subject to verify one first; if this screen accepts none of its verified mailboxes, stop and escalate.'
        : reason === 'PHONE_ONLY_ROWS_RETAINED' ? 'PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it.'
        : reason === 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' ? "UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: This erasure observed an address-matched registration or CFP submission linked to an account not verified for this request. Address-matched data was erased. Account-keyed rows under other addresses, if any, were outside this erasure's scope. Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope."
        : reason === 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' ? 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: the identity provider returned an unsupported account identifier; account-wide erasure requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure.'
        : reason === 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: The identity provider returned an unsupported account identifier for the submitted address; erasing rows keyed to that identifier requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. Check whether any retained rows belong to a different linked account with a supported identifier. If so, submit the erasure as the operator for an accepted, verified mailbox of that account. If no mailbox is verified, ask the subject to verify one first; if this screen accepts none of its verified mailboxes, stop and escalate.'
        : (result.alreadyErased ? committed.retained.some(row => !['AuditLog', 'DomainEvent'].includes(row.model))
            ? 'Erasure completed (already anonymized; idempotent no-op).' : 'Erasure completed (no matching records; no-op).'
            : 'Erasure completed after catalog verification.');
      const { requestId, status, registrationsUpdated, scholarshipApplicationsUpdated, virtualRegistrationsUpdated, ticketOrdersUpdated,
        groupSeatsUpdated, cfpSubmissionsUpdated, speakerCommsUpdated, volunteerProfilesUpdated, volunteerBenefitGrantsUpdated } = result;
      await completeErasureRequest(db, request, { verifiedAt: verification.verifiedAt, progress: verification.progress, pass, notes: copiedIdentityRetained ? `${notes} ${COPIED_IDENTITY_RETENTION_NOTE}` : notes, requestedByClerkId: input.requestedByClerkId,
        receipt: processReceipt({ subjectEmail, requestId, status, reason: result.reason, counts: { rowsUpdated, registrationsUpdated, scholarshipApplicationsUpdated,
          virtualRegistrationsUpdated, ticketOrdersUpdated, groupSeatsUpdated, cfpSubmissionsUpdated, speakerCommsUpdated, volunteerProfilesUpdated, volunteerBenefitGrantsUpdated } }),
      });
      return result;
    }
    throw new Error('ERASURE_VERIFICATION_INCOMPLETE');
  } catch (error) {
    const reason = error instanceof VolunteerWaiverErasureManualReviewError
      ? passCommitted ? 'A volunteer waiver was found after erasure writes were committed; manual review required; erasure is partially applied.' : 'Volunteer waiver acceptance requires manual review before erasure'
      : error && typeof error === 'object' && 'code' in error && error.code === 'P2028' ? 'ERASURE_TRANSACTION_TIMEOUT'
      : error instanceof Error && ['ERASURE_TRANSACTION_TIMEOUT', 'ERASURE_VERIFICATION_INCOMPLETE', 'ERASURE_ROW_LIMIT_EXCEEDED'].includes(error.message) ? error.message : 'ERASURE_FAILED';
    try { await failErasureRequest(db, request, reason); }
    catch { throw new Error('ERASURE_FAILED'); } // Recovery may leave PROCESSING for the watchdog; never expose storage details.
    if (error instanceof VolunteerWaiverErasureManualReviewError && !passCommitted) throw new VolunteerWaiverErasureManualReviewError();
    throw new Error(reason);
  }
}
