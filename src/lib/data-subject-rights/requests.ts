/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { WATCHDOG_PROCESS_ACTION, processReceipt } from './receipts';
import { discoverLedgerIds, normalizeSubjectEmail, subjectLedgerKey } from './alias';
import { runErasureTransaction, type DataSubjectTransactionalDb } from './subject';

/** Shared by admission and the hourly recovery job. */
export const DSAR_STALE_PROCESSING_MS = 15 * 60 * 1000;

const ACTIVE_ERASURE = 'An erasure request is already processing for this subject';

/**
 * The nullable unique claim serializes concurrent confirmations, including two
 * empty discovery results. Historical plaintext rows are checked by discovered
 * id. Deployment must drain old versions that do not populate this claim.
 * Stale claims are retired with an audit receipt before admitting a retry.
 */
export async function createErasureRequest(
  db: DataSubjectTransactionalDb,
  input: { subjectEmail: string; requestedByClerkId: string | null; eventId?: string | null },
) {
  const key = subjectLedgerKey(input.subjectEmail);
  const ids = await discoverLedgerIds(db, input.subjectEmail);
  const now = new Date();
  const cutoff = new Date(now.getTime() - DSAR_STALE_PROCESSING_MS);
  const isSubject = (email: string) => email === key || normalizeSubjectEmail(email) === normalizeSubjectEmail(input.subjectEmail);
  const active = ids.length ? (await db.dataSubjectRequest.findMany({ where: { id: { in: ids } } }))
    .filter((row) => row.type === 'ERASURE' && row.status === 'PROCESSING' && isSubject(row.subjectEmail)) : [];
  if (active.some((row) => !(row.updatedAt < cutoff))) throw new Error(ACTIVE_ERASURE);
  if (active.length > 0) {
    await runErasureTransaction(db, async (tx) => {
      const current = await tx.dataSubjectRequest.findMany({ where: { id: { in: active.map((row) => row.id) } } });
      for (const row of current) {
        if (row.type !== 'ERASURE' || row.status !== 'PROCESSING' || !isSubject(row.subjectEmail)) continue;
        // Serializable isolation protects this read from a concurrent progress write.
        if (!(row.updatedAt < cutoff)) throw new Error(ACTIVE_ERASURE);
        await tx.dataSubjectRequest.update({ where: { id: row.id }, data: {
          subjectEmail: key, status: 'FAILED', activeErasureKey: null, completedAt: now,
          notes: 'ERR_JOB_004: stale PROCESSING request retired before an admin retry; completion was not verified.',
        } });
        await tx.auditLog.create({ data: {
          actorType: 'SYSTEM', actorId: 'data-subject-erasure', action: WATCHDOG_PROCESS_ACTION,
          entityType: 'DataSubjectRequest', entityId: row.id,
          diff: processReceipt({ subjectEmail: row.subjectEmail, requestId: row.id, status: 'FAILED', reason: 'ERR_JOB_004' }),
        } });
      }
    });
  }
  try {
    return await db.dataSubjectRequest.create({ data: {
      type: 'ERASURE', subjectEmail: key, activeErasureKey: key, status: 'PROCESSING',
      requestedByClerkId: input.requestedByClerkId, eventId: input.eventId ?? null,
      notes: 'Erasure in progress',
    } });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      throw new Error(ACTIVE_ERASURE);
    }
    throw error;
  }
}
