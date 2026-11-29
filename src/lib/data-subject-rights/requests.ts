/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { findUserIdsWithVerifiedEmail, findVerifiedEmailsForUser } from '@/lib/identity/provider';
import { WATCHDOG_PROCESS_ACTION, processReceipt, processActor } from './receipts';
import { accountErasureKey, historicalProcessActor, discoverLedgerIds, erasureKeyBytes, isAnonymizedEmail, isLedgerKey, isValidSubjectEmail, normalizeSubjectEmail, rewriteDiscoveredLedger, subjectLedgerKey } from './alias';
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
  // Provider calls are outside every database transaction. Missing configuration throws.
  const verified = await findUserIdsWithVerifiedEmail(email);
  if (!Array.isArray(verified) || verified.some(id => typeof id !== 'string')) throw new Error('Invalid verified subject ownership');
  const verifiedClerkIds = [...new Set(verified)];
  if (verifiedClerkIds.length > 1) throw new Error('Ambiguous verified subject ownership');
  const key = subjectLedgerKey(email);
  const accountClaim = verifiedClerkIds.length ? accountErasureKey(verifiedClerkIds[0]) : undefined;
  const accountClaimRefusalReason = accountClaim === null ? 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' as const : undefined;
  const claim = accountClaim ?? key;
  if (accountClaim) {
    const addresses = await findVerifiedEmailsForUser(verifiedClerkIds[0]);
    if (!Array.isArray(addresses) || addresses.some(address => typeof address !== 'string' || !isValidSubjectEmail(address)) ||
        !addresses.includes(email)) throw new Error('Invalid verified subject ownership');
    // A previously unverified mailbox may still hold its own address claim.
    const addressClaims = addresses.filter(address => address !== email).map(subjectLedgerKey);
    const activeAddresses = await db.dataSubjectRequest.findMany({ where: { type: 'ERASURE', status: 'PROCESSING', activeErasureKey: { in: addressClaims } } });
    if (activeAddresses.length) throw new Error(ACTIVE_ERASURE);
  }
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
  const active = history.filter(row => row.type === 'ERASURE' && row.status === 'PROCESSING' && owns(row));
  if (claimed && (claimed.type !== 'ERASURE' || claimed.status !== 'PROCESSING')) throw new Error('Invalid active erasure claim');
  if (active.some(row => !(row.updatedAt instanceof Date) || !(row.updatedAt < cutoff))) throw new Error(ACTIVE_ERASURE);
  if (active.length) {
    await runErasureTransaction(db, async tx => {
      const current = await tx.dataSubjectRequest.findMany({ where: { id: { in: active.map(row => row.id) } } });
      for (const row of current) {
        if (row.type !== 'ERASURE' || row.status !== 'PROCESSING' || !owns(row)) continue;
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
    }).catch(error => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') throw new Error(ACTIVE_ERASURE);
      throw error;
    });
  }
  try {
    const request = await db.dataSubjectRequest.create({ data: {
      type: 'ERASURE', subjectEmail: key, activeErasureKey: claim, status: 'PROCESSING',
      requestedByClerkId: input.requestedByClerkId, eventId: input.eventId ?? null, notes: accountClaimRefusalReason ?? 'Erasure in progress',
    } });
    // The verified account still serializes admission for an alias, but an
    // alias input cannot expand product ownership beyond its exact mailbox.
    return { ...request, activeErasureKey: claim, accountClaimRefusalReason, verifiedClerkIds: isAnonymizedEmail(email) || !accountClaim ? [] : verifiedClerkIds };
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') throw new Error(ACTIVE_ERASURE);
    throw error;
  }
}

type Claim = { id: string; subjectEmail: string; activeErasureKey: string | null };
/** Read by ID within the subject transaction so retirement conflicts with progress. */
export async function assertErasureClaim(db: DataSubjectDb, claim: Claim): Promise<void> {
  const row = await db.dataSubjectRequest.findUnique({ where: { id: claim.id } });
  if (!claim.activeErasureKey || !row || row.type !== 'ERASURE' || row.status !== 'PROCESSING' ||
      row.subjectEmail !== claim.subjectEmail || row.activeErasureKey !== claim.activeErasureKey) {
    throw new Error('Erasure claim is no longer active');
  }
}
