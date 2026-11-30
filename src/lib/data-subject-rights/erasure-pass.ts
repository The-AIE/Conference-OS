/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { PHONE_ONLY_RETENTION_NOTE, accountErasureKey, isAnonymizedEmail, rewriteDiscoveredLedger, subjectLedgerKey } from "./alias";
import { assertErasureClaim, progressErasureRequest } from "./requests";
import { ERASURE_PROCESS_ACTION, processReceipt } from "./receipts";
import { runErasureTransaction, type DataSubjectTransactionalDb } from "./subject";
import { ERASURE_POLICIES, erasureRowCount, inspectErasureObservation, type ErasureObservation, type RetainedErasureRow } from "./erasure-discovery";
import { applyErasureDelta } from "./erasure-adapters";
type Claim = { id: string; subjectEmail: string; activeErasureKey: string | null };
/** Internal pass only: the orchestrator performs completion and post-commit verification; activation wires it into the public entry. */
export async function executeErasurePass(db: DataSubjectTransactionalDb, observation: ErasureObservation, claim: Claim, options: { maxRows?: number; pass?: number } = {}) {
  const maxRows = options.maxRows ?? 5000, pass = options.pass ?? 1;
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 5000 || !Number.isInteger(pass) || pass < 1 || pass > 3) throw new Error("Invalid erasure pass budget");
  if (erasureRowCount(observation) > maxRows) throw new Error("ERASURE_ROW_LIMIT_EXCEEDED");
  if (!claim.activeErasureKey || claim.subjectEmail !== subjectLedgerKey(observation.subject.subjectEmail)) throw new Error("Erasure claim subject mismatch");
  const clerkIds = observation.subject.clerkIds;
  if (clerkIds.length > 1 || (clerkIds.length === 1 &&
      (isAnonymizedEmail(observation.subject.subjectEmail) || accountErasureKey(clerkIds[0]) !== claim.activeErasureKey))) {
    throw new Error("Erasure claim account mismatch");
  }
  const reason = observation.phoneOnlyRetained ? "PHONE_ONLY_ROWS_RETAINED" as const : undefined;

  return runErasureTransaction(db, async tx => {
    await assertErasureClaim(tx, claim);
    const targets = await inspectErasureObservation(tx, observation);
    const retained: RetainedErasureRow[] = [];
    let rowsUpdated = 0;
    const counts: Record<string, number> = {};
    const unverifiedAccountRowsRetained = targets.some(({ model, row }) => ["Registration", "CfpSubmission"].includes(model) && row.clerkUserId && !clerkIds.includes(String(row.clerkUserId)));
    for (const { model, row, delta } of targets) {
      const written = Object.keys(delta).length ? await applyErasureDelta(tx, model, row, delta) : {};
      if (Object.keys(delta).length) { rowsUpdated++; counts[model] = (counts[model] ?? 0) + 1; }
      const spec = ERASURE_POLICIES.find(s => s.model === model)!;
      const fields = [...new Set([...Object.keys(spec.redact), ...spec.email ?? [], ...spec.phone ?? [], ...(spec.id ?? []).map(([field]) => field)])];
      retained.push({ model, id: row.id, ...(model === "Registration" ? { identityEmail: observation.subject.registrationEmails?.[row.id] ?? String(row.email) } : model === "CfpSubmission" ? { identityEmail: observation.subject.cfpEmails?.[row.id] ?? String(row.email) } : {}), projection: Object.fromEntries(fields.map(field => [field, Object.hasOwn(written, field) ? written[field] : row[field]])) });
    }
    await rewriteDiscoveredLedger(tx, observation.subject.subjectEmail, observation.ledgerIds.filter(id => id !== claim.id));
    await progressErasureRequest(tx, claim, reason ? PHONE_ONLY_RETENTION_NOTE : undefined);
    const receipt = await tx.auditLog.create({ data: { actorType: "SYSTEM", actorId: "data-subject-erasure", action: ERASURE_PROCESS_ACTION,
      entityType: "DataSubjectRequest", entityId: claim.id,
      diff: processReceipt({ subjectEmail: observation.subject.subjectEmail, requestId: claim.id, status: "PROCESSING", pass, ...(reason ? { reason } : {}), counts: { rowsUpdated } }),
    } });
    // Only commit resolves this result. Retained projections include raw third-party
    // values: never persist, log, or return them as a job step result (P5).
    return { receiptId: receipt.id, rowsUpdated, retained, counts, unverifiedAccountRowsRetained, ...(reason ? { reason } : {}) };
  }).catch((error: unknown) => {
    if (error && typeof error === "object" && "code" in error && error.code === "P2028") {
      throw Object.assign(new Error("ERASURE_TRANSACTION_TIMEOUT"), { code: "ERASURE_TRANSACTION_TIMEOUT" });
    }
    throw error;
  });
}
