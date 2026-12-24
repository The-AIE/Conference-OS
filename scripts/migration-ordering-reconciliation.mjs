/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Reviewed reconciliation for out-of-order upstream migrations (#824).
 *
 * A downstream installation can carry its own migration that sorts after
 * every upstream migration written before the next sync (for example an
 * installation-only migration dated later than the upstream history). When
 * upstream migrations written in between are synced downstream, they are
 * "added" directories that sort before the installation's latest base
 * migration, and Gate A of migration-ordering-guard.mjs rejects them. They
 * cannot be renamed downstream without diverging from upstream names, and
 * the applied installation migration cannot be renamed either.
 *
 * prisma migrate deploy applies every migration not yet recorded in
 * _prisma_migrations. On an existing installation database the synced
 * upstream migrations therefore run after the installation-only migration,
 * while a clean install runs them before it. That is safe only when both
 * orders produce the same schema.
 *
 * This module lets a repository declare that case explicitly in
 * prisma/migration-ordering-reconciliation.json:
 *
 *   {
 *     "version": 1,
 *     "reconciliations": [
 *       {
 *         "appliedAfter": "<installation migration directory>",
 *         "appliedAfterDigest": "<sha256 of that directory's migration.sql>",
 *         "migrations": { "<upstream directory>": "<sha256 of its migration.sql>" },
 *         "evidence": "<clean-install and upgrade rehearsal reference>"
 *       }
 *     ]
 *   }
 *
 * An out-of-order added directory is accepted only when ALL of these hold:
 *   - it is listed under a declared appliedAfter migration;
 *   - its migration.sql at HEAD matches the declared sha256;
 *   - the appliedAfter migration exists on the base and at HEAD, unchanged,
 *     and matches its declared sha256;
 *   - every base migration that sorts after the added directory is either
 *     the declared appliedAfter migration or another declared out-of-order
 *     migration, so nothing undeclared is jumped over.
 * Everything else stays rejected, Gate B (renamed or deleted migrations) is
 * unchanged, and a malformed reconciliation file fails closed. With no file
 * the guard behaves exactly as before.
 */

import { createHash } from "node:crypto";

export const RECONCILIATION_PATH = "prisma/migration-ordering-reconciliation.json";

const SHA256_RE = /^[0-9a-f]{64}$/;

export function sha256Hex(content) {
  return createHash("sha256").update(content).digest("hex");
}

function q(value) {
  return JSON.stringify(value);
}

/**
 * @param {string | null | undefined} text file contents, or null when absent
 */
export function parseReconciliationManifest(text) {
  if (text == null) return { reconciliations: [], errors: [] };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { reconciliations: [], errors: [RECONCILIATION_PATH + " is not valid JSON."] };
  }
  const errors = [];
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { reconciliations: [], errors: [RECONCILIATION_PATH + " must be a JSON object."] };
  }
  if (parsed.version !== 1) errors.push(RECONCILIATION_PATH + ' must set "version": 1.');
  if (!Array.isArray(parsed.reconciliations)) {
    errors.push(RECONCILIATION_PATH + ' must contain a "reconciliations" array.');
    return { reconciliations: [], errors };
  }
  const reconciliations = [];
  parsed.reconciliations.forEach((entry, index) => {
    const where = RECONCILIATION_PATH + " reconciliations[" + index + "]";
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(where + " must be an object.");
      return;
    }
    if (typeof entry.appliedAfter !== "string" || !entry.appliedAfter) {
      errors.push(where + ".appliedAfter must be a migration directory name.");
    }
    if (!SHA256_RE.test(entry.appliedAfterDigest ?? "")) {
      errors.push(where + ".appliedAfterDigest must be a lowercase sha256 hex digest.");
    }
    if (typeof entry.evidence !== "string" || !entry.evidence.trim()) {
      errors.push(where + ".evidence must describe the clean-install and upgrade rehearsal.");
    }
    const migrations = entry.migrations;
    if (!migrations || typeof migrations !== "object" || Array.isArray(migrations)) {
      errors.push(where + ".migrations must be an object of directory name to sha256.");
      return;
    }
    for (const [name, digest] of Object.entries(migrations)) {
      if (!SHA256_RE.test(digest ?? "")) {
        errors.push(where + ".migrations[" + q(name) + "] must be a lowercase sha256 hex digest.");
      }
      if (typeof entry.appliedAfter === "string" && name >= entry.appliedAfter) {
        errors.push(
          where + ".migrations[" + q(name) + "] does not sort before appliedAfter " + q(entry.appliedAfter) + ".",
        );
      }
    }
    reconciliations.push({
      appliedAfter: entry.appliedAfter,
      appliedAfterDigest: entry.appliedAfterDigest,
      migrations: { ...migrations },
      evidence: entry.evidence,
    });
  });
  return { reconciliations, errors };
}

/**
 * Split Gate A failures into reconciled and still out-of-order directories.
 */
export function evaluateReconciliation({
  baseDirs,
  outOfOrder,
  reconciliations,
  manifestErrors = /** @type {string[]} */ ([]),
  readHeadSql,
  readBaseSql,
}) {
  const base = [...new Set(baseDirs)].sort();
  const baseSet = new Set(base);
  const reconciled = [];
  const rejected = [];
  const errors = [...manifestErrors];
  if (manifestErrors.length > 0) {
    return { reconciled, rejected: [...outOfOrder], errors };
  }

  // Only a declared migration that is itself newly added and out of order
  // may stand in for a later base migration. A declaration naming a migration
  // already on the base branch is rejected, so it cannot hide that migration
  // from the undeclared-later check without its digest being validated.
  const outOfOrderSet = new Set(outOfOrder);
  const declaredOutOfOrder = new Set();
  for (const entry of reconciliations) {
    for (const name of Object.keys(entry.migrations)) {
      if (baseSet.has(name)) {
        errors.push(
          'Reconciliation declares ' + q(name) + ', which is already on the base branch; only newly added migrations can be reconciled.',
        );
        continue;
      }
      if (outOfOrderSet.has(name)) declaredOutOfOrder.add(name);
    }
  }

  for (const name of outOfOrder) {
    const entry = reconciliations.find((candidate) => Object.hasOwn(candidate.migrations, name));
    if (!entry) {
      rejected.push(name);
      continue;
    }
    const problems = [];
    const headSql = readHeadSql(name);
    if (headSql == null) {
      problems.push(q(name) + " has no migration.sql at HEAD");
    } else if (sha256Hex(headSql) !== entry.migrations[name]) {
      problems.push(q(name) + " migration.sql does not match its declared sha256");
    }
    if (!baseSet.has(entry.appliedAfter)) {
      problems.push("declared appliedAfter migration " + q(entry.appliedAfter) + " is not on the base branch");
    } else {
      const baseSql = readBaseSql(entry.appliedAfter);
      const afterSql = readHeadSql(entry.appliedAfter);
      if (baseSql == null || afterSql == null) {
        problems.push("declared appliedAfter migration " + q(entry.appliedAfter) + " has no migration.sql");
      } else {
        if (baseSql !== afterSql) {
          problems.push("declared appliedAfter migration " + q(entry.appliedAfter) + " was edited");
        }
        if (sha256Hex(baseSql) !== entry.appliedAfterDigest) {
          problems.push(
            "declared appliedAfter migration " + q(entry.appliedAfter) + " does not match its declared sha256",
          );
        }
      }
    }
    const undeclaredLater = base.filter(
      (dir) => dir > name && dir !== entry.appliedAfter && !declaredOutOfOrder.has(dir),
    );
    if (undeclaredLater.length > 0) {
      problems.push(
        "base migration(s) " + undeclaredLater.map(q).join(", ") + " sort after " + q(name) + " but are not declared",
      );
    }
    if (problems.length > 0) {
      rejected.push(name);
      errors.push("Reconciliation rejected for " + q(name) + ": " + problems.join("; ") + ".");
    } else {
      reconciled.push(name);
    }
  }
  return { reconciled, rejected, errors };
}
