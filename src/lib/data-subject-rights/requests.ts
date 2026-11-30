/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { findUserIdsWithVerifiedEmail, findVerifiedEmailsForUser } from '@/lib/identity/provider';
import { WATCHDOG_PROCESS_ACTION, ERASURE_VERIFIED_ACTION, processReceipt, processActor } from './receipts';
import { PHONE_ONLY_RETENTION_NOTE, accountErasureKey, historicalProcessActor, isFixedRequestNote, discoverLedgerIds, erasureKeyBytes, isAnonymizedEmail, isLedgerKey, isValidSubjectEmail, normalizeSubjectEmail, rewriteDiscoveredLedger, subjectLedgerKey } from './alias';
import { runErasureTransaction, type DataSubjectDb, type DataSubjectTransactionalDb } from './subject';

/** Shared by admission and the hourly recovery job. */
export const DSAR_STALE_PROCESSING_MS = 15 * 60 * 1000;

const ACTIVE_ERASURE = 'An erasure request is already processing for this subject';

/** One address keeps its own ledger reference; verified accounts share one exclusive claim. */
export async function createErasureRequest(
  db: DataSubjectTransactionalDb,
  input: { subjectEmail: string; requestedByClerkId: string | null; eventId?: string | null },
) {
  erasureKeyBytes();
  const email = normalizeSubjectEmail(input.subjectEmail);
  if (!isValidSubjectEmail(email)) throw new Error('Invalid subject email');
  if (processActor(input.requestedByClerkId) === 'unknown') throw new Error('Invalid process operator identifier');
  // Initial ownership limits product scope; admission refreshes exclusion evidence below.
  const verified = await findUserIdsWithVerifiedEmail(email);
  if (!Array.isArray(verified) || verified.some(id => typeof id !== 'string')) throw new Error('Invalid verified subject ownership');
  const verifiedClerkIds = [...new Set(verified)];
  if (verifiedClerkIds.length > 1) throw new Error('Ambiguous verified subject ownership');
  const key = subjectLedgerKey(email);
  const accountClaim = verifiedClerkIds.length ? accountErasureKey(verifiedClerkIds[0]) : undefined;
  const claim = accountClaim ?? key;
  const ids = await discoverLedgerIds(db, email);
  const claimed = await db.dataSubjectRequest.findUnique({ where: { activeErasureKey: claim } });
  if (claimed) ids.push(claimed.id);
  const now = new Date();
  const cutoff = new Date(now.getTime() - DSAR_STALE_PROCESSING_MS);
  const isSubject = (value: string) => value === key || normalizeSubjectEmail(value) === email;
  const owns = (row: { subjectEmail: string; activeErasureKey: string | null }) => isSubject(row.subjectEmail) || row.activeErasureKey === claim;
  const history = ids.length ? await db.dataSubjectRequest.findMany({ where: { id: { in: [...new Set(ids)] } } }) : [];
  for (const row of history) {
    if (!['ERASURE', 'EXPORT'].includes(row.type) || !['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'].includes(row.status) ||
        !(row.updatedAt instanceof Date) || !Number.isFinite(row.updatedAt.getTime())) throw new Error('Invalid historical request evidence');
  }
  if (claimed && (claimed.type !== 'ERASURE' || claimed.status !== 'PROCESSING')) throw new Error('Invalid active erasure claim');
  try {
    return await runErasureTransaction(db, async tx => {
      // Serializable predicate reads protect overlapping database admissions.
      // A mailbox linked only after this transaction reads provider ownership cannot be seen here.
      // That external window needs the real-PostgreSQL proof and operator procedure in layer 3 P6.
      const processing = await tx.dataSubjectRequest.findMany({ where: { type: 'ERASURE', status: 'PROCESSING' } });
      const currentOwners = await findUserIdsWithVerifiedEmail(email);
      if (!Array.isArray(currentOwners) || currentOwners.some(id => typeof id !== 'string') ||
          new Set(currentOwners).size > 1 || (accountClaim && !currentOwners.includes(verifiedClerkIds[0]))) {
        throw new Error('Invalid verified subject ownership');
      }
      const currentAccount = currentOwners.length ? accountErasureKey(currentOwners[0]) : null;
      const conflicts = new Set([claim, key, ...(currentAccount ? [currentAccount] : [])]);
      const verifiedSubjects = new Set([email]);
      if (currentOwners.length) {
        const addresses = await findVerifiedEmailsForUser(currentOwners[0]);
        if (!Array.isArray(addresses) || addresses.some(address => typeof address !== 'string' || Buffer.byteLength(address, 'utf8') > 254 || !/^(?:"(?:[^"\\\r\n]|\\[^\r\n])+"|[^\s"@]+)@[^\s@"<>]+\.[^\s@"<>]+$/.test(address)) ||
            !addresses.includes(email)) throw new Error('Invalid verified subject ownership');
        for (const address of addresses) { conflicts.add(subjectLedgerKey(address)); verifiedSubjects.add(normalizeSubjectEmail(address)); }
      }
      if (processing.some(row => !owns(row) && ((row.activeErasureKey !== null && conflicts.has(row.activeErasureKey)) || conflicts.has(row.subjectEmail) || verifiedSubjects.has(normalizeSubjectEmail(row.subjectEmail))))) throw new Error(ACTIVE_ERASURE);
      for (const row of processing.filter(owns)) {
        if (!(row.updatedAt instanceof Date) || !(row.updatedAt < cutoff)) throw new Error(ACTIVE_ERASURE);
        // A foreign-address account claim must already have a keyed ledger reference.
        if (!isSubject(row.subjectEmail) && !isLedgerKey(row.subjectEmail)) throw new Error('Unverifiable historical claim');
        if (isSubject(row.subjectEmail)) await rewriteDiscoveredLedger(tx, email, [row.id]);
        const subjectKey = isSubject(row.subjectEmail) ? key : row.subjectEmail;
        await tx.dataSubjectRequest.update({ where: { id: row.id, status: 'PROCESSING', AND: [{ activeErasureKey: row.activeErasureKey }], updatedAt: row.updatedAt }, data: {
          subjectEmail: subjectKey, requestedByClerkId: historicalProcessActor(row.requestedByClerkId), status: 'FAILED', activeErasureKey: null, completedAt: now, resultUrl: null,
          notes: 'ERR_JOB_004: stale PROCESSING request retired before an admin retry; completion was not verified.',
        } });
        await tx.auditLog.create({ data: {
          actorType: 'SYSTEM', actorId: 'data-subject-erasure', action: WATCHDOG_PROCESS_ACTION,
          entityType: 'DataSubjectRequest', entityId: row.id,
          diff: processReceipt({ subjectEmail: subjectKey, requestId: row.id, status: 'FAILED', reason: 'ERR_JOB_004' }),
        } });
      }
      const accountClaimRefusalReason = accountClaim === null || (currentOwners.length > 0 && currentAccount === null) ? 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' as const : undefined;
      const admittedClaim = currentAccount ?? claim;
      const request = await tx.dataSubjectRequest.create({ data: {
        type: 'ERASURE', subjectEmail: key, activeErasureKey: admittedClaim, status: 'PROCESSING',
        requestedByClerkId: input.requestedByClerkId, eventId: input.eventId ?? null, notes: accountClaimRefusalReason ?? 'Erasure in progress',
      } });
      // The verified account still serializes admission for an alias, but an
      // alias input cannot expand product ownership beyond its exact mailbox.
      return { ...request, activeErasureKey: admittedClaim, accountClaimRefusalReason, verifiedClerkIds: isAnonymizedEmail(email) || !accountClaim ? [] : verifiedClerkIds };
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error) {
      if (error.code === 'P2034') throw new Error('Erasure admission is busy. Please try again later.');
      if (['P2002', 'P2025'].includes(String(error.code))) throw new Error(ACTIVE_ERASURE);
    }
    throw error;
  }
}

type Claim = { id: string; subjectEmail: string; activeErasureKey: string | null };
/** Read by ID within the subject transaction so retirement conflicts with progress. */
export async function assertErasureClaim(db: DataSubjectDb, claim: Claim): Promise<Date> {
  const row = await db.dataSubjectRequest.findUnique({ where: { id: claim.id } });
  if (!claim.activeErasureKey || !row || row.type !== 'ERASURE' || row.status !== 'PROCESSING' ||
      row.subjectEmail !== claim.subjectEmail || row.activeErasureKey !== claim.activeErasureKey) {
    throw new Error('Erasure claim is no longer active');
  }
  if (!(row.updatedAt instanceof Date) || !Number.isFinite(row.updatedAt.getTime())) throw new Error('Invalid erasure progress');
  return row.updatedAt;
}

/** Progress and product writes share the pass transaction. */
export async function progressErasureRequest(tx: DataSubjectDb, claim: Claim, notes?: typeof PHONE_ONLY_RETENTION_NOTE) {
  if (!claim.activeErasureKey) throw new Error('Erasure claim is no longer active');
  await tx.dataSubjectRequest.update({ where: { id: claim.id, status: 'PROCESSING', activeErasureKey: claim.activeErasureKey }, data: { updatedAt: new Date(), ...(notes ? { notes } : {}) } });
}

/** Completion attests a read snapshot; later product writes remain possible. */
export async function completeErasureRequest(db: DataSubjectTransactionalDb, claim: Claim, evidence: {
  verifiedAt: Date; progress: Date; pass: number; notes: string; requestedByClerkId: string | null;
  receipt: ReturnType<typeof processReceipt>;
}) {
  if (!claim.activeErasureKey) throw new Error('Erasure claim is no longer active');
  const activeErasureKey = claim.activeErasureKey;
  return runErasureTransaction(db, async tx => {
    const progress = await assertErasureClaim(tx, claim);
    if (!isFixedRequestNote(evidence.notes)) throw new Error('Invalid erasure completion note');
    if (progress.getTime() !== evidence.progress.getTime()) throw new Error('Erasure progress changed');
    await tx.dataSubjectRequest.update({
      where: { id: claim.id, status: 'PROCESSING', activeErasureKey, updatedAt: evidence.progress },
      data: { status: 'COMPLETED', activeErasureKey: null, completedAt: new Date(), notes: evidence.notes },
    });
    const receipt = processReceipt({ subjectEmail: claim.subjectEmail, requestId: claim.id, status: 'COMPLETED',
      counts: evidence.receipt.counts, reason: evidence.receipt.reason, pass: evidence.pass, verifiedAt: evidence.verifiedAt.toISOString() });
    await tx.auditLog.create({ data: { actorType: 'HUMAN', actorId: processActor(evidence.requestedByClerkId), action: ERASURE_VERIFIED_ACTION,
      entityType: 'DataSubjectRequest', entityId: claim.id, diff: receipt } });
    await tx.domainEvent.create({ data: { actorType: 'HUMAN', actorId: processActor(evidence.requestedByClerkId), name: ERASURE_VERIFIED_ACTION, payload: receipt } });
  });
}

/** A retired worker must not overwrite the outcome of its replacement. */
export async function failErasureRequest(db: DataSubjectDb, claim: Claim, notes: string) {
  if (!['ERASURE_FAILED', 'ERASURE_TRANSACTION_TIMEOUT', 'ERASURE_VERIFICATION_INCOMPLETE', 'ERASURE_ROW_LIMIT_EXCEEDED', 'Volunteer waiver acceptance requires manual review before erasure',
  'A volunteer waiver was found after erasure writes were committed; manual review required; erasure is partially applied.'].includes(notes)) throw new Error('Invalid erasure failure note');
  await db.dataSubjectRequest.updateMany({ where: { id: claim.id, status: 'PROCESSING', activeErasureKey: claim.activeErasureKey },
    data: { status: 'FAILED', activeErasureKey: null, completedAt: new Date(), notes } });
}
