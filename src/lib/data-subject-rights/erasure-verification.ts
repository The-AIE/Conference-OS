/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from "@prisma/client";
import { canonicalLedgerDelta } from "./alias";
import { assertErasureClaim } from "./requests";
import { discoverErasure, inspectErasureObservation, type ErasureObservation, type RetainedErasureRow } from "./erasure-discovery";
import { readErasureRows } from "./erasure-adapters";
import { ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS, ERASE_DATA_SUBJECT_TX_TIMEOUT_MS, type DataSubjectTransactionalDb } from "./subject";

/** Discovery, ownership checks and exact pending decisions share one read snapshot. */
export async function verifyErasure(db: DataSubjectTransactionalDb, subject: ErasureObservation["subject"],
  retained: readonly RetainedErasureRow[], claim: { id: string; subjectEmail: string; activeErasureKey: string | null }, passReceiptIds: readonly string[] = []) {
  return db.$transaction(async tx => {
    const progress = await assertErasureClaim(tx, claim);
    const observation = await discoverErasure(tx, subject, retained, 5000, { sameSnapshot: true, passReceiptIds });
    const targets = await inspectErasureObservation(tx, observation, true);
    const unverifiedAccountRowsRetained = targets.some(({ model, row }) => ["Registration", "CfpSubmission"].includes(model) && row.clerkUserId && !observation.subject.clerkIds.includes(String(row.clerkUserId)));
    const ledgers = await readErasureRows(tx, "DataSubjectRequest", observation.ledgerIds);
    if (ledgers.length !== observation.ledgerIds.length) throw new Error("ERASURE_INCOMPLETE_READ");
    const ledgerPending = ledgers.some(row => Object.keys(canonicalLedgerDelta(row as Parameters<typeof canonicalLedgerDelta>[0], subject.subjectEmail)).length > 0);
    return { observation, progress, unverifiedAccountRowsRetained, verifiedAt: new Date(), pending: ledgerPending || targets.some(target => Object.keys(target.delta).length > 0) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: ERASE_DATA_SUBJECT_TX_TIMEOUT_MS, maxWait: ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS });
}
