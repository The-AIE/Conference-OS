/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { subjectLedgerKey, erasureKeyBytes, normalizeSubjectEmail, isValidSubjectEmail, subjectEmailLookupValues } from './alias';
import { EXPORT_PROCESS_ACTION, processReceipt, processActor } from './receipts';
import { runErasureTransaction, type DataSubjectTransactionalDb } from './subject';
import { collectSubjectExport, ExportRowLimitError } from './export-read';
import { SubjectExportError } from './export-error';
import { serializeSubjectExport } from './export-serialize';

/**
 * Legacy compatibility filter for explicit email/account matches.
 * The public exporter uses collector ownership checks and projection instead.
 */
export function filterExportRowsToSubject<
  T extends { email?: string | null; clerkUserId?: string | null },
>(
  rows: T[],
  subjectEmail: string,
  subjectClerkUserIds: ReadonlySet<string>
): T[] {
  const emails = new Set(
    subjectEmailLookupValues(subjectEmail).map((e) => e.toLowerCase())
  );
  return rows.filter((row) => {
    if (row.email && emails.has(row.email.trim().toLowerCase())) return true;
    if (row.clerkUserId && subjectClerkUserIds.has(row.clerkUserId)) return true;
    return false;
  });
}

export type DataSubjectExportBundle = {
  exportedAt: string;
  subjectEmail: string;
  subjectClerkUserIds: string[];
  formatVersion: 2;
  models: Record<string, Record<string, unknown>[]>;
  knownLimits: {
    notes: readonly string[];
    exclusions: Record<string, { reason: string; exportedFields: readonly string[] }>;
    retainedReferenceColumns: Readonly<Record<string, string>>;
  };
  registrations: unknown[];
  scholarshipApplications: unknown[];
  virtualRegistrations: unknown[];
  ticketOrders: unknown[];
  groupSeats: unknown[];
  cfpSubmissions: unknown[];
  speakerComms: unknown[];
  volunteerProfiles: unknown[];
  volunteerBenefitGrants: unknown[];
  volunteerWaiverAcceptances: unknown[];
};
export type ExportDataSubjectResult = {
  requestId: string;
  status: 'COMPLETED';
  alreadyEmpty: boolean;
  bundle: DataSubjectExportBundle;
  json: string;
  csv: string;
};

/** Collect one projected snapshot; publish only after atomic bookkeeping succeeds. */
export async function exportDataSubject(
  db: DataSubjectTransactionalDb,
  input: { subjectEmail: string; requestedByClerkId: string | null; eventId?: string | null },
): Promise<ExportDataSubjectResult> {
  const subjectEmail = normalizeSubjectEmail(input.subjectEmail);
  if (!isValidSubjectEmail(subjectEmail)) throw new Error('Invalid subject email');
  erasureKeyBytes();
  let requestId: string | undefined;
  try {
    const actorId = processActor(input.requestedByClerkId);
    const request = await db.dataSubjectRequest.create({ data: {
      type: 'EXPORT', subjectEmail: subjectLedgerKey(subjectEmail), status: 'PROCESSING',
      requestedByClerkId: actorId, eventId: input.eventId ?? null, notes: 'Export in progress',
    } });
    requestId = request.id;
    const collection = await collectSubjectExport(db, { subjectEmail });
    const artifact = serializeSubjectExport(subjectEmail, collection);
    const completedAt = new Date();
    const receipt = processReceipt({ subjectEmail, requestId, status: 'COMPLETED',
      counts: {}, formatVersion: 2, completedAt: completedAt.toISOString(),
      modelCounts: Object.fromEntries(Object.entries(collection.models).map(([model, rows]) => [model, rows.length])),
    });
    await runErasureTransaction(db, async tx => {
      await tx.dataSubjectRequest.update({ where: { id: requestId, status: 'PROCESSING' }, data: {
        activeErasureKey: null, status: 'COMPLETED', completedAt, notes: 'Export completed.', resultUrl: null,
      } });
      await tx.auditLog.create({ data: { actorType: 'HUMAN', actorId, action: EXPORT_PROCESS_ACTION,
        entityType: 'DataSubjectRequest', entityId: request.id, diff: receipt,
      } });
    });
    return { requestId, status: 'COMPLETED', alreadyEmpty: collection.rowCount === 0, ...artifact };
  } catch (error) {
    const reason = error instanceof ExportRowLimitError ? 'EXPORT_ROW_LIMIT_EXCEEDED' : 'EXPORT_FAILED';
    if (requestId) {
      try {
        await db.dataSubjectRequest.updateMany({ where: { id: requestId, status: 'PROCESSING' }, data: {
          activeErasureKey: null, status: 'FAILED', notes: reason, completedAt: new Date(),
        } });
      } catch { /* Leave PROCESSING for the watchdog if failure bookkeeping is unavailable. */ }
    }
    if (error instanceof ExportRowLimitError) throw new ExportRowLimitError();
    throw new SubjectExportError(requestId);
  }
}
