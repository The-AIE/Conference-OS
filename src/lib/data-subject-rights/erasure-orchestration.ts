/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { erasureKeyBytes } from './alias';
import { retentionReason, retentionNote } from "./retention";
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
      const reason = retentionReason([
        ...(phoneOnlyRowsRetained ? ["PHONE_ONLY_ROWS_RETAINED" as const] : []),
        ...(unverifiedAccountRowsRetained ? ["UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED" as const] : []),
        ...(request.accountClaimRefusalReason ? [request.accountClaimRefusalReason] : []),
        ...(copiedIdentityRetained ? ["COPIED_IDENTITY_ROWS_RETAINED" as const] : []),
      ]);
      const result: EraseDataSubjectResult = {
        requestId: request.id, status: 'COMPLETED', reason, alreadyErased: rowsUpdated === 0,
        registrationsUpdated: counts.Registration ?? 0, scholarshipApplicationsUpdated: counts.ScholarshipApplication ?? 0,
        virtualRegistrationsUpdated: counts.VirtualRegistration ?? 0, ticketOrdersUpdated: counts.TicketOrder ?? 0,
        groupSeatsUpdated: counts.GroupSeat ?? 0, cfpSubmissionsUpdated: counts.CfpSubmission ?? 0,
        speakerCommsUpdated: counts.SpeakerComm ?? 0, volunteerProfilesUpdated: counts.VolunteerProfile ?? 0,
        volunteerBenefitGrantsUpdated: counts.VolunteerBenefitGrant ?? 0,
        anonymizedEmail: isAnonymizedEmail(subjectEmail) ? subjectEmail : anonymizeEmail(subjectEmail),
      };
      const notes = retentionNote(reason, result.alreadyErased ? committed.retained.some(row => !['AuditLog', 'DomainEvent'].includes(row.model))
        ? 'Erasure completed (already anonymized; idempotent no-op).' : 'Erasure completed (no matching records; no-op).'
        : 'Erasure completed after catalog verification.');
      const { requestId, status, registrationsUpdated, scholarshipApplicationsUpdated, virtualRegistrationsUpdated, ticketOrdersUpdated,
        groupSeatsUpdated, cfpSubmissionsUpdated, speakerCommsUpdated, volunteerProfilesUpdated, volunteerBenefitGrantsUpdated } = result;
      await completeErasureRequest(db, request, { verifiedAt: verification.verifiedAt, progress: verification.progress, pass, notes, requestedByClerkId: input.requestedByClerkId,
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
