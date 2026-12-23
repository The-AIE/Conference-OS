/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { splitSqlStatements } from "../../scripts/schema-diff-guard.mjs";
import { lintMigrationSql } from "../../scripts/migration-lint.mjs";
import { EXPECTED_MIGRATION_DIRECTORIES } from "./migration-ledger-literals";
import { assertMigrationLedger } from "../helpers/migration-ledger";

it("pins the approved invoice ownership index as one additive concurrent statement", () => {
  const sql = readFileSync("prisma/migrations/20261216221500_invoice_capture_order_index/migration.sql", "utf8");
  const statements = splitSqlStatements(sql);
  if (statements === null) throw new Error("Migration must be parseable SQL");
  expect(statements).toHaveLength(1);
  expect(statements[0].replace(/\s+/g, " ").trim()).toBe(
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS "AuditLog_invoice_capture_orderId_idx" ON "AuditLog" (("diff" #> \'{orderId}\')) WHERE "action" = \'invoice.capture\'',
  );
  expect(lintMigrationSql(sql).safe).toBe(true);
});

it("requires the invoice capture index ledger entry and rejects an unapplied migration", () => {
  const name = "20261216221500_invoice_capture_order_index";
  expect(EXPECTED_MIGRATION_DIRECTORIES.filter(entry => entry === name)).toEqual([name]);
  const rows = EXPECTED_MIGRATION_DIRECTORIES.map(migration_name => ({
    migration_name, finished_at: new Date(0), rolled_back_at: null,
  }));
  expect(() => assertMigrationLedger([...EXPECTED_MIGRATION_DIRECTORIES], rows)).not.toThrow();
  expect(() => assertMigrationLedger([...EXPECTED_MIGRATION_DIRECTORIES],
    rows.filter(row => row.migration_name !== name))).toThrow("migration ledger mismatch");
});
