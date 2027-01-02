/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { lintMigrationSql } from "../../scripts/migration-lint.mjs";
import { splitSqlStatements } from "../../scripts/schema-diff-guard.mjs";
import { EXPECTED_MIGRATION_DIRECTORIES } from "./migration-ledger-literals";

const ORIGINAL = "20261224202400_sponsor_pass_assignee_878";
const GUARD = "20270102020000_sponsor_pass_assignee_guard_878";
const ORIGINAL_SHA256 =
  "9abcc4649b4cb86e30b055839186b30480006a40bc59f3245fac8d8779f5d514";

function readMigration(name: string): string {
  return readFileSync(`prisma/migrations/${name}/migration.sql`, "utf8");
}

it("leaves the applied #878 migration bytes unchanged", () => {
  const bytes = readFileSync(`prisma/migrations/${ORIGINAL}/migration.sql`);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(ORIGINAL_SHA256);
  expect(bytes.toString("utf8")).toContain('ADD COLUMN     "lastSentAt"');
  expect(bytes.toString("utf8")).not.toMatch(/IF NOT EXISTS/i);
});

it("adds a later guarded migration that creates the #878 columns only when missing", () => {
  expect(EXPECTED_MIGRATION_DIRECTORIES).toContain(GUARD);
  expect(GUARD > ORIGINAL).toBe(true);
  const sql = readMigration(GUARD);
  const statements = splitSqlStatements(sql);
  if (statements === null) throw new Error("Guard migration must be parseable SQL");
  expect(statements.map((statement) => statement.replace(/\s+/g, " ").trim())).toEqual([
    'ALTER TABLE "SponsorCompTicket" ADD COLUMN IF NOT EXISTS "assigneeEmail" TEXT',
    'ALTER TABLE "SponsorCompTicket" ADD COLUMN IF NOT EXISTS "assigneeName" TEXT',
    'ALTER TABLE "SponsorCompTicket" ADD COLUMN IF NOT EXISTS "lastSentAt" TIMESTAMP(3)',
  ]);
  expect(lintMigrationSql(sql).safe).toBe(true);
});
