/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  classifyDestructiveStatement,
  inspectMigrationSql,
  inspectSchemaDiff,
  redactDatabaseCredentials,
  splitSqlStatements,
  summarizeApprovedOperations,
} from "../../scripts/schema-diff-guard.mjs";

describe("schema diff guard", () => {
  it("accepts Prisma's empty migration output", () => {
    expect(inspectSchemaDiff("-- This is an empty migration.\n")).toEqual({
      safe: true,
      approved: [],
      rejected: [],
    });
  });

  it("does not let an empty-migration comment hide a real statement", () => {
    const result = inspectSchemaDiff(`
      -- This is an empty migration.
      DROP TABLE "Registration";
    `);

    expect(result.safe).toBe(false);
    expect(result.rejected).toHaveLength(1);
  });

  it("accepts additive tables, enums, indexes, constraints, and optional fields", () => {
    const result = inspectSchemaDiff(`
      CREATE TYPE "BadgeKind" AS ENUM ('ATTENDEE', 'SPEAKER');
      CREATE TABLE "Badge" (
        "id" TEXT NOT NULL,
        "label" TEXT NOT NULL,
        CONSTRAINT "Badge_pkey" PRIMARY KEY ("id")
      );
      ALTER TABLE "Event" ADD COLUMN "badgeLabel" TEXT,
      ADD COLUMN "badgeNotes" TEXT DEFAULT 'bring lunch, water';
      ALTER TABLE "Badge" ADD CONSTRAINT "Badge_eventId_fkey"
        FOREIGN KEY ("eventId") REFERENCES "Event"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE;
      CREATE UNIQUE INDEX "Badge_label_key" ON "Badge"("label");
      ALTER TYPE "BadgeKind" ADD VALUE 'VOLUNTEER';
    `);

    expect(result.safe).toBe(true);
    expect(result.rejected).toEqual([]);
    expect(result.approved.map(({ operation }) => operation)).toEqual([
      "create enum",
      "create table",
      "add optional column",
      "add constraint",
      "create index",
      "add enum value",
    ]);
    expect(summarizeApprovedOperations(result.approved)).toContain(
      "add optional column x1"
    );
  });

  it.each([
    'DROP TABLE "Registration";',
    'ALTER TABLE "Event" DROP COLUMN "name";',
    'ALTER TABLE "Event" RENAME COLUMN "name" TO "title";',
    'ALTER TABLE "Event" ALTER COLUMN "name" SET NOT NULL;',
    'DROP INDEX "Registration_email_key";',
    'TRUNCATE TABLE "Registration";',
  ])("rejects destructive SQL: %s", (sql) => {
    const result = inspectSchemaDiff(sql);

    expect(result.safe).toBe(false);
    expect(result.rejected).toHaveLength(1);
  });

  it("approves a NOT NULL column that has a DEFAULT (backfills existing rows)", () => {
    const result = inspectSchemaDiff(
      'ALTER TABLE "Event" ADD COLUMN "required" TEXT NOT NULL DEFAULT \'x\';'
    );

    expect(result.safe).toBe(true);
    expect(result.rejected).toHaveLength(0);
  });

  it("rejects a NOT NULL column with no default (would fail on existing rows)", () => {
    const result = inspectSchemaDiff(
      'ALTER TABLE "Event" ADD COLUMN "required" TEXT NOT NULL;'
    );

    expect(result.safe).toBe(false);
    expect(result.rejected).toHaveLength(1);
  });

  it("rejects an unknown operation instead of guessing that it is safe", () => {
    const result = inspectSchemaDiff(
      'COMMENT ON TABLE "Event" IS \'production event\';'
    );

    expect(result.safe).toBe(false);
  });

  it("does not split semicolons or commas inside quoted values", () => {
    const statements = splitSqlStatements(`
      ALTER TABLE "Event" ADD COLUMN "note" TEXT DEFAULT 'one; two, three';
      CREATE INDEX "Event_note_idx" ON "Event"("note");
    `);

    expect(statements).toHaveLength(2);
    expect(inspectSchemaDiff(statements.join(";")).safe).toBe(true);
  });

  it("inspectMigrationSql rejects destructive statements even when schema would match", () => {
    const drop = inspectMigrationSql('DROP TABLE "Registration";');
    expect(drop.safe).toBe(false);
    expect(drop.rejected[0].reason).toBe("DROP TABLE");

    const truncate = inspectMigrationSql('TRUNCATE TABLE "Registration";');
    expect(truncate.safe).toBe(false);

    const deleteAll = inspectMigrationSql('DELETE FROM "Registration";');
    expect(deleteAll.safe).toBe(false);
    expect(classifyDestructiveStatement('DELETE FROM "Registration"')).toBe(
      "DELETE"
    );

    const additive = inspectMigrationSql(
      'ALTER TABLE "Event" ADD COLUMN "badgeLabel" TEXT;'
    );
    expect(additive.safe).toBe(true);
  });

  it("redacts full URLs and encoded credentials from command output", () => {
    const databaseUrl =
      "postgresql://schema_user:p%40ssword@example.neon.tech/neondb";
    const output = [
      databaseUrl,
      "schema_user failed to authenticate",
      "password p%40ssword decoded as p@ssword",
    ].join("\n");

    const redacted = redactDatabaseCredentials(output, databaseUrl);

    expect(redacted).not.toContain(databaseUrl);
    expect(redacted).not.toContain("schema_user");
    expect(redacted).not.toContain("p%40ssword");
    expect(redacted).not.toContain("p@ssword");
    expect(redacted).toContain("[REDACTED_DATABASE_URL]");
  });
});
