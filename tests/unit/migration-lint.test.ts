/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  formatMigrationLintErrors,
  hasMigrationOverrideLabel,
  isMigrationOverrideEnabled,
  lintMigrationFiles,
  lintMigrationSql,
  lintMigrationStatement,
  MIGRATION_OVERRIDE_LABEL,
  parseMigrationLintArgs,
} from "../../scripts/migration-lint.mjs";
import { hashNormalizedStatement } from "../../scripts/schema-diff-guard.mjs";

describe("migration-lint (#1290)", () => {
  describe("override detection", () => {
    it("recognizes the migration-override label on objects and strings", () => {
      expect(hasMigrationOverrideLabel([{ name: MIGRATION_OVERRIDE_LABEL }])).toBe(
        true
      );
      expect(hasMigrationOverrideLabel([MIGRATION_OVERRIDE_LABEL])).toBe(true);
      expect(hasMigrationOverrideLabel([{ name: "enhancement" }])).toBe(false);
      expect(hasMigrationOverrideLabel(null)).toBe(false);
    });

    it("parses MIGRATION_OVERRIDE / --override flags", () => {
      expect(isMigrationOverrideEnabled("1")).toBe(true);
      expect(isMigrationOverrideEnabled("true")).toBe(true);
      expect(isMigrationOverrideEnabled("0")).toBe(false);
      expect(parseMigrationLintArgs(["--override", "a.sql"]).override).toBe(true);
      expect(parseMigrationLintArgs(["a.sql"]).files).toEqual(["a.sql"]);
    });
  });

  describe("statement classification", () => {
    it("approves additive CREATE TABLE / ADD COLUMN", () => {
      expect(
        lintMigrationStatement(
          'CREATE TABLE "Widget" ( "id" TEXT NOT NULL, CONSTRAINT "Widget_pkey" PRIMARY KEY ("id") )'
        ).ok
      ).toBe(true);
      expect(
        lintMigrationStatement(
          'ALTER TABLE "Widget" ADD COLUMN "note" TEXT'
        ).ok
      ).toBe(true);
    });

    it("approves ADD COLUMN NOT NULL with DEFAULT (Postgres backfill)", () => {
      expect(
        lintMigrationStatement(
          'ALTER TABLE "Widget" ADD COLUMN "flag" BOOLEAN NOT NULL DEFAULT false'
        ).ok
      ).toBe(true);
    });

    it("rejects ADD COLUMN NOT NULL without DEFAULT", () => {
      const result = lintMigrationStatement(
        'ALTER TABLE "Widget" ADD COLUMN "flag" BOOLEAN NOT NULL'
      );
      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/non-additive/i);
    });

    it("rejects DROP / RENAME / type-narrowing (ALTER COLUMN TYPE)", () => {
      expect(
        lintMigrationStatement('DROP TABLE "Widget"').ok
      ).toBe(false);
      expect(
        lintMigrationStatement(
          'ALTER TABLE "Widget" RENAME COLUMN "a" TO "b"'
        ).ok
      ).toBe(false);
      expect(
        lintMigrationStatement(
          'ALTER TABLE "Widget" ALTER COLUMN "name" TYPE VARCHAR(10)'
        ).ok
      ).toBe(false);
    });

    it("allows non-additive SQL only with override or a drift exception", () => {
      const sql = 'ALTER TABLE "Widget" ADD COLUMN "flag" BOOLEAN NOT NULL';
      expect(lintMigrationStatement(sql, { override: true }).ok).toBe(true);

      const hash = hashNormalizedStatement(sql);
      const withException = lintMigrationStatement(sql, {
        migration: "20260811000000_example",
        exceptions: [
          {
            migration: "20260811000000_example",
            statementHash: hash,
            reason: "test exception",
          },
        ],
      });
      expect(withException.ok).toBe(true);
      expect(withException.operation).toMatch(/coordinator-exempted/);
    });
  });

  describe("file-level lint", () => {
    it("rejects a migration body with mixed additive + destructive SQL", () => {
      const result = lintMigrationSql(`
        CREATE TABLE "Ok" ( "id" TEXT NOT NULL, PRIMARY KEY ("id") );
        DROP TABLE "Victim";
      `);
      expect(result.safe).toBe(false);
      expect(result.rejected.some((r) => /DROP TABLE/i.test(r.reason))).toBe(
        true
      );
    });

    it("passes additive-only multi-statement SQL", () => {
      const result = lintMigrationSql(`
        CREATE TABLE "Ok" ( "id" TEXT NOT NULL, PRIMARY KEY ("id") );
        CREATE INDEX "Ok_id_idx" ON "Ok"("id");
      `);
      expect(result.safe).toBe(true);
      expect(result.approved.length).toBe(2);
    });

    it("formats CI error lines naming the migration and override label", () => {
      const result = lintMigrationFiles(
        [
          {
            path: "prisma/migrations/20260811000000_bad/migration.sql",
            migration: "20260811000000_bad",
            sql: 'DROP TABLE "X";',
          },
        ],
        { exceptions: [] }
      );
      expect(result.safe).toBe(false);
      const lines = formatMigrationLintErrors(result);
      expect(lines[0]).toContain("20260811000000_bad");
      expect(lines[0]).toContain(MIGRATION_OVERRIDE_LABEL);
    });

    it("override makes a destructive file safe with a warning operation", () => {
      const result = lintMigrationFiles(
        [
          {
            path: "prisma/migrations/20260811000000_bad/migration.sql",
            migration: "20260811000000_bad",
            sql: 'DROP TABLE "X";',
          },
        ],
        { override: true, exceptions: [] }
      );
      expect(result.safe).toBe(true);
      expect(result.override).toBe(true);
    });
  });
});
