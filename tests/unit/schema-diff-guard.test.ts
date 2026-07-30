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

  it("rejects DROP VIEW and DROP OWNED", () => {
    expect(classifyDestructiveStatement('DROP VIEW "RegistrationSummary";')).toBe(
      "DROP VIEW"
    );
    expect(classifyDestructiveStatement("DROP OWNED BY schema_user;")).toBe(
      "DROP OWNED"
    );

    const dropView = inspectMigrationSql('DROP VIEW "RegistrationSummary";');
    expect(dropView.safe).toBe(false);
    expect(dropView.rejected[0].reason).toBe("DROP VIEW");
  });

  it("rejects DELETE/UPDATE wrapped in a leading CTE (evades a naive ^DELETE/^UPDATE anchor)", () => {
    const cteDelete = inspectMigrationSql(`
      WITH stale AS (SELECT id FROM "Registration" WHERE "createdAt" < now() - interval '1 year')
      DELETE FROM "Registration" WHERE id IN (SELECT id FROM stale);
    `);
    expect(cteDelete.safe).toBe(false);
    expect(cteDelete.rejected[0].reason).toBe("DELETE");

    const cteUpdate = inspectMigrationSql(`
      WITH targets AS (SELECT id FROM "Registration")
      UPDATE "Registration" SET status = 'archived';
    `);
    expect(cteUpdate.safe).toBe(false);
    expect(cteUpdate.rejected[0].reason).toBe("UPDATE without WHERE");

    // A CTE feeding an UPDATE that itself has a WHERE clause is still fine —
    // only unconditional UPDATE/DELETE is destructive, CTE or not.
    const cteUpdateWithWhere = inspectMigrationSql(`
      WITH targets AS (SELECT id FROM "Registration")
      UPDATE "Registration" SET status = 'archived' WHERE id IN (SELECT id FROM targets);
    `);
    expect(cteUpdateWithWhere.safe).toBe(true);
  });

  it("rejects a data-modifying CTE body, not only a CTE-prefixed trailing command", () => {
    // PostgreSQL allows a CTE body itself to be DELETE/UPDATE/INSERT ("data-modifying
    // CTE") — the trailing SELECT just reads the RETURNING rows. This really deletes.
    expect(
      classifyDestructiveStatement(
        'WITH gone AS (DELETE FROM "Registration" RETURNING *) SELECT * FROM gone'
      )
    ).toBe("DELETE");

    expect(
      classifyDestructiveStatement(
        'WITH gone AS (UPDATE "Registration" SET status = \'archived\' RETURNING *) SELECT * FROM gone'
      )
    ).toBe("UPDATE without WHERE");

    // A data-modifying CTE body with a WHERE clause is still safe, same as top-level.
    expect(
      classifyDestructiveStatement(
        'WITH gone AS (UPDATE "Registration" SET status = \'archived\' WHERE id = \'1\' RETURNING *) SELECT * FROM gone'
      )
    ).toBeNull();

    // The destructive body can be any one of multiple comma-separated CTEs, not
    // just the first.
    expect(
      classifyDestructiveStatement(
        'WITH a AS (SELECT 1), b AS (DELETE FROM "Registration") SELECT * FROM a, b'
      )
    ).toBe("DELETE");
  });

  it("still approves a foreign-key ON DELETE/ON UPDATE clause (not a false positive from the CTE recursion)", () => {
    // classifyDestructiveStatement directly, not inspectSchemaDiff — that helper
    // only runs classifyAdditiveStatement and never touches the destructive-SQL
    // path this PR changed, so it wouldn't actually exercise the regression.
    const statement = `ALTER TABLE "Badge" ADD CONSTRAINT "Badge_eventId_fkey"
        FOREIGN KEY ("eventId") REFERENCES "Event"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE`;
    expect(classifyDestructiveStatement(statement)).toBeNull();

    const migrationResult = inspectMigrationSql(statement + ";");
    expect(migrationResult.safe).toBe(true);
  });

  it("catches AS MATERIALIZED / AS NOT MATERIALIZED data-modifying CTE bodies", () => {
    // PostgreSQL's explicit materialization modifiers are valid before a CTE's
    // body parens too, not just bare `AS (`.
    expect(
      classifyDestructiveStatement(
        'WITH gone AS MATERIALIZED (DELETE FROM "Registration" RETURNING *) SELECT * FROM gone'
      )
    ).toBe("DELETE");

    expect(
      classifyDestructiveStatement(
        'WITH changed AS NOT MATERIALIZED (UPDATE "Registration" SET status = \'archived\' RETURNING *) SELECT * FROM changed'
      )
    ).toBe("UPDATE without WHERE");
  });

  it("extracts a CTE body correctly when the CTE has an explicit column list", () => {
    expect(
      classifyDestructiveStatement(
        'WITH gone(id, email) AS (DELETE FROM "Registration" RETURNING id, email) SELECT * FROM gone'
      )
    ).toBe("DELETE");
  });

  it("rejects DROP MATERIALIZED VIEW", () => {
    expect(
      classifyDestructiveStatement('DROP MATERIALIZED VIEW "RegistrationSummary";')
    ).toBe("DROP MATERIALIZED VIEW");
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
