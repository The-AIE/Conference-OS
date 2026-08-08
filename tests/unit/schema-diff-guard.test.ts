/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  classifyAdditiveStatement,
  classifyDestructiveStatement,
  hashNormalizedStatement,
  inspectCommittedMigrations,
  inspectMigrationSql,
  inspectSchemaDiff,
  matchDriftException,
  parseCtePrologue,
  parseDoBlockBody,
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
    if (statements === null) throw new Error("expected a real split, not null");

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

  it("rejects 21-deep nested CTE wrapping a DELETE (depth cap must fail closed)", () => {
    let sql = 'DELETE FROM "T"';
    for (let i = 0; i < 21; i++) sql = `WITH c${i} AS (${sql}) SELECT 1`;
    expect(classifyDestructiveStatement(sql)).not.toBeNull();
  });

  it("rejects a WITH statement whose prologue cannot be parsed", () => {
    const sql = 'WITH /* comment */ gone AS (DELETE FROM "T" RETURNING *) SELECT 1';
    expect(classifyDestructiveStatement(sql)).not.toBeNull();
  });

  it("rejects a genuinely unparseable WITH prologue (parseCtePrologue returns null) instead of falling through to approved", () => {
    // parseCtePrologue() requires whitespace between WITH and the CTE name
    // (`/^WITH\s+.../`); classifyDestructiveStatement's own `/^WITH\b/` guard
    // only checks for a word boundary, which "WITH(" also satisfies. That gap
    // is exactly the bug: parseCtePrologue returns null here (confirmed via
    // direct call below), and pre-fix this statement — which wraps a real
    // unconditional DELETE — classified as `null` (approved). Independently
    // reproduced against origin/main before this fix landed.
    const sql = 'WITH(gone AS (DELETE FROM "T" RETURNING *)) SELECT 1';
    expect(parseCtePrologue(sql)).toBeNull();
    expect(classifyDestructiveStatement(sql)).not.toBeNull();
  });

  it("still approves a benign SELECT CTE nested well under the depth cap (no false-positive regression)", () => {
    let sql = 'SELECT 1';
    for (let i = 0; i < 10; i++) sql = `WITH c${i} AS (${sql}) SELECT * FROM c${i}`;
    expect(classifyDestructiveStatement(sql)).toBeNull();
  });

  it("intentionally rejects an entirely benign statement that happens to arrive at the depth cap (fail-closed by design, not a bug)", () => {
    // Found by cross-vendor (Codex) review of this PR: a trivially-safe leaf
    // statement (no CTE/DO of its own left to recurse into) that merely
    // *arrives* at depth 20 via its caller's nesting is rejected too, same as
    // a genuinely-destructive one would be. This is deliberate, not an
    // oversight — the guard can't distinguish "this specific leaf happens to
    // be safe" from "we've stopped being able to prove anything past this
    // depth" without doing more analysis than a 20-deep nest ever warrants in
    // real migrations, and issue #950's own acceptance criteria explicitly
    // asked for depth >= 20 to reject unconditionally. Erring toward
    // over-rejection (false positive, human has to look) is the correct
    // direction for a fail-closed prod-migration guard; erring toward
    // under-rejection (false negative, a destructive statement slips through)
    // is not.
    let sql = 'SELECT 1';
    for (let i = 0; i < 20; i++) sql = `WITH c${i} AS (${sql}) SELECT * FROM c${i}`;
    expect(classifyDestructiveStatement(sql)).not.toBeNull();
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

  it("rejects UPDATE without WHERE even when \"WHERE\" appears inside a string literal in the SET list", () => {
    // The old check was a substring test for "WHERE" anywhere after SET —
    // satisfied here even though this UPDATE has no real filter and would
    // touch every row.
    const result = inspectMigrationSql(
      `UPDATE "Registration" SET "note" = 'WHERE absent, ask ops';`
    );
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("UPDATE without WHERE");
  });

  it("rejects UPDATE without WHERE even when a WHERE clause exists only inside an unrelated subquery", () => {
    // The outer UPDATE itself has no filter and would touch every row; the
    // WHERE belongs to the subquery computing the new value, not to the
    // UPDATE's own row selection.
    const result = inspectMigrationSql(
      `UPDATE "Registration" SET "status" = (SELECT "status" FROM "StatusDefault" WHERE "id" = 1);`
    );
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("UPDATE without WHERE");
  });

  it("still approves an UPDATE whose own WHERE clause sits alongside an unrelated subquery WHERE", () => {
    const result = inspectMigrationSql(
      `UPDATE "Registration" SET "status" = (SELECT "status" FROM "StatusDefault" WHERE "id" = 1) WHERE "id" = '42';`
    );
    expect(result.safe).toBe(true);
  });

  it("does not let a dollar-quoted string's parentheses desync statement splitting", () => {
    // A plain `$$...$$` function body containing unbalanced-looking parens
    // (from the naive paren-counter's point of view) used to throw off
    // splitting for everything after it in the same migration file.
    const sql = `
      CREATE FUNCTION "touch_updated_at"() RETURNS trigger AS $$
      BEGIN
        NEW."updatedAt" = now();
        IF (NEW."id" IS NOT NULL) THEN
          RETURN NEW;
        END IF;
      END;
      $$ LANGUAGE plpgsql;
      ALTER TABLE "Event" ADD COLUMN "touchedAt" TIMESTAMP;
    `;
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(2);

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(true);
    expect(result.approved.map(({ operation }) => operation)).toContain(
      "add optional column"
    );
  });

  it("tracks a tagged dollar-quote ($tag$...$tag$) the same way, including nested-looking $$ inside it", () => {
    const sql = `
      CREATE FUNCTION "f"() RETURNS void AS $body$
      DECLARE
        msg text := $$literal with (parens) and even $$ nested markers$$;
      BEGIN
        NULL;
      END;
      $body$ LANGUAGE plpgsql;
      CREATE INDEX "Event_name_idx" ON "Event"("name");
    `;
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(2);
    expect(inspectMigrationSql(sql).safe).toBe(true);
  });

  it("does not false-positive on a destructive-sounding phrase inside a dollar-quoted literal NESTED inside a DO block's own body (issue #955)", () => {
    // `maskQuotedLiterals()` correctly leaves a DO block's own primary
    // `$do$...$do$` body unmasked (real PL/pgSQL code, must stay scannable)
    // — but a SECOND dollar-quote opened while already inside that body
    // (here `$msg$...$msg$`, a RAISE NOTICE argument) is a nested STRING
    // LITERAL, not more code, and its content is inert character data even
    // though it happens to spell out a destructive-sounding phrase.
    const dropTable = `DO $do$ BEGIN RAISE NOTICE $msg$DROP TABLE nonsense$msg$; END $do$;`;
    expect(classifyDestructiveStatement(dropTable)).toBeNull();
    expect(inspectMigrationSql(dropTable).safe).toBe(true);

    const truncate = `DO $do$ BEGIN RAISE NOTICE $msg$TRUNCATE everything$msg$; END $do$;`;
    expect(classifyDestructiveStatement(truncate)).toBeNull();
    expect(inspectMigrationSql(truncate).safe).toBe(true);

    // The same false-positive shape PR #954's own new MERGE patterns hit,
    // per issue #955's own report — confirms the fix isn't pattern-specific.
    const merge = `DO $do$ BEGIN RAISE NOTICE $msg$WHEN MATCHED THEN DELETE$msg$; END $do$;`;
    expect(classifyDestructiveStatement(merge)).toBeNull();
  });

  it("still rejects a GENUINELY destructive statement inside a DO block, even one that also contains a nested dollar-quoted literal (issue #955 regression guard)", () => {
    // The fix must not swing the other way into fail-open: a real DELETE
    // sitting alongside (not inside) the nested literal must still reject.
    const sql = `DO $do$ BEGIN RAISE NOTICE $msg$just a log line$msg$; DELETE FROM "T"; END $do$;`;
    expect(classifyDestructiveStatement(sql)).toBe("DELETE");
  });

  it("does not false-positive on a destructive-sounding phrase inside a dollar-quoted literal nested inside a CREATE FUNCTION body (issue #955)", () => {
    // Unlike DO blocks, a CREATE FUNCTION body is never recursed into
    // separately elsewhere in this file — the top-level masked scan IS the
    // only thing that inspects its content, so this path matters on its
    // own, not just as an echo of the DO-block case above.
    const sql = `CREATE OR REPLACE FUNCTION f() RETURNS void AS $fn$ BEGIN RAISE NOTICE $x$DROP TABLE fake$x$; END $fn$ LANGUAGE plpgsql;`;
    expect(classifyDestructiveStatement(sql)).toBeNull();
  });

  it("still rejects a genuinely destructive statement written directly in a CREATE FUNCTION body (issue #955 regression guard)", () => {
    const sql = `CREATE FUNCTION f() RETURNS void AS $$ BEGIN DROP TABLE victims; END $$ LANGUAGE plpgsql;`;
    expect(classifyDestructiveStatement(sql)).toBe("DROP TABLE");
  });

  it("masks a dollar-quoted literal used as a plain value OUTSIDE any DO/FUNCTION body — no primary body exists to leave unmasked (issue #955)", () => {
    // A bare INSERT/UPDATE/SELECT never has a PL/pgSQL body — a dollar-quote
    // appearing in one, even as the very first one in the statement, is
    // just an alternate way to write a string literal and must be masked
    // like any other, not granted the DO/FUNCTION "primary body" exception.
    const sql = `INSERT INTO "Log" ("message") VALUES ($tag$note: don't actually DROP TABLE anything$tag$);`;
    expect(classifyDestructiveStatement(sql)).toBeNull();
  });

  it("extends the RAISE-message inert-literal treatment to WARNING/EXCEPTION, not just NOTICE (issue #955)", () => {
    // PostgreSQL's RAISE statement accepts several level keywords, all with
    // the same "format and log/raise, never execute as SQL" semantics —
    // isRaiseMessageSinkBoundary() must recognize all of them, not just the
    // one keyword used in the issue's own repro.
    const warning = `DO $do$ BEGIN RAISE WARNING $msg$DROP TABLE nonsense$msg$; END $do$;`;
    expect(classifyDestructiveStatement(warning)).toBeNull();

    const exception = `DO $do$ BEGIN RAISE EXCEPTION $msg$DROP TABLE nonsense$msg$; END $do$;`;
    expect(classifyDestructiveStatement(exception)).toBeNull();
  });

  it("does NOT mask a nested dollar-quote used as dynamic SQL via EXECUTE — that string genuinely runs as SQL, unlike a RAISE message (cross-vendor review finding on this PR)", () => {
    // The first version of this fix masked EVERY nested dollar-quote
    // unconditionally, which closed the RAISE-message false-positive above
    // but opened a real fail-open regression: PL/pgSQL's EXECUTE statement
    // runs its string argument AS SQL, so a nested dollar-quoted string
    // passed to EXECUTE is NOT inert the way a RAISE message argument is.
    // maskQuotedLiterals() must tell these two nested-dollar-quote shapes
    // apart — masking one and leaving the other visible to the scan — not
    // treat "nested dollar-quote" as a single undifferentiated case.
    const direct = `DO $do$ BEGIN EXECUTE $sql$DROP TABLE victims$sql$; END $do$;`;
    expect(classifyDestructiveStatement(direct)).toBe("DROP TABLE");

    // The same gap via the also-common EXECUTE format(...) idiom, where the
    // dollar-quoted string is itself an argument to format() rather than
    // sitting immediately after EXECUTE — must still be caught.
    const viaFormat = `DO $do$ BEGIN EXECUTE format($sql$TRUNCATE %I$sql$, 'victims'); END $do$;`;
    expect(classifyDestructiveStatement(viaFormat)).toBe("TRUNCATE");
  });

  it("does not let a `-- RAISE NOTICE` comment spoof the RAISE-message exception for an unrelated, genuinely-executed nested dollar-quote (cross-vendor review round 2 finding on this PR)", () => {
    // A narrower version of this fix still had a real bypass: once inside
    // an opaque (unmasked) nested span like EXECUTE's own target string,
    // any FURTHER `$tag$` sequence found deeper inside it was still
    // independently re-checked by isRaiseMessageSinkBoundary() against raw,
    // un-parsed text — so a `--` line comment that happens to end in
    // "RAISE NOTICE" right before a genuinely-executed inner dollar-quoted
    // string satisfied that check and got masked, hiding real dynamic SQL
    // nested two EXECUTE/DO levels deep. The fix: once a nested dollar-quote
    // is NOT provably a RAISE-message argument, its entire span becomes
    // fully opaque — nothing inside it, comments included, is re-examined
    // as a boundary of any kind until its own exact closing tag reappears
    // (matching how Postgres's own lexer treats dollar-quoted content: a
    // `--` inside one is literal text, not a real comment, either).
    const sql = `DO $outer$
BEGIN
  EXECUTE $sql$
    DO $inner$
    BEGIN
      EXECUTE -- RAISE NOTICE
      $evil$DROP TABLE victims$evil$;
    END;
    $inner$;
  $sql$;
END;
$outer$;`;
    expect(classifyDestructiveStatement(sql)).toBe("DROP TABLE");
    expect(inspectMigrationSql(sql).safe).toBe(false);
  });

  it("does not mask an UNTERMINATED nested/standalone dollar-quote tag — that would blank everything to the end of the string, hiding real destructive text that follows (self-discovered adversarial gap on this PR)", () => {
    // Both masking paths (a RAISE-message argument, and a plain literal in a
    // statement with no primary body) assume the tag actually closes again
    // somewhere ahead. A malformed or adversarially-crafted statement whose
    // dollar-quote tag never closes would otherwise mask every character
    // from the open tag to the end of the string — silently hiding a real
    // destructive statement that follows it, on origin/main (which never
    // masks anything) correctly still caught this via the top-level
    // unanchored scan alone. Confirmed via direct A/B against origin/main
    // that only THIS specific shape regressed (an anchored keyword like
    // DELETE, which requires start-of-statement, was already unreachable
    // here on origin/main too, for an unrelated pre-existing reason in
    // parseDoBlockBody/splitOutsideQuotes' own statement-splitting — filed
    // separately, out of scope for maskQuotedLiterals).
    const unterminatedRaiseArg = `DO $do$ BEGIN RAISE NOTICE $msg$oops no closing tag; DROP TABLE "T"; END $do$;`;
    expect(classifyDestructiveStatement(unterminatedRaiseArg)).toBe(
      "DROP TABLE"
    );

    const unterminatedBareLiteral = `INSERT INTO "Log" VALUES ($tag$unterminated); TRUNCATE "T";`;
    expect(classifyDestructiveStatement(unterminatedBareLiteral)).toBe(
      "TRUNCATE"
    );
  });

  it("extracts a CTE body correctly even when a dollar-quoted literal inside it contains parens", () => {
    const statement = `WITH gone AS (
        UPDATE "Registration"
        SET "note" = $$has (parens) inside$$
        RETURNING *
      ) SELECT * FROM gone`;
    // The UPDATE inside the CTE body has no WHERE, so it's still destructive
    // — this proves parseCtePrologue found the real body boundary (matching
    // ")" ends the CTE, not a stray ")" inside the dollar-quoted literal).
    expect(classifyDestructiveStatement(statement)).toBe(
      "UPDATE without WHERE"
    );
  });

  it("does not mistake a `$tag$`-shaped substring inside an unquoted identifier for a dollar-quote opener", () => {
    // PostgreSQL unquoted identifiers may contain a literal `$` after the
    // first character (a column named `foo$tag$bar` is legal). Without a
    // boundary check, `$tag$` here would be misread as opening a
    // dollar-quoted string that never closes, silently swallowing the real
    // destructive UPDATE that follows.
    const sql = `CREATE TABLE t (foo$tag$bar int); UPDATE victims SET deleted = true;`;
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(2);

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("UPDATE without WHERE");
  });

  it("also treats a non-ASCII identifier character before $tag$ as an identifier-continuation, not a quote boundary", () => {
    // The identifier-continuation check must be Unicode-aware the same way
    // hasGenuineTopLevelWhere() is — an identifier like `αtag$bar` (or any
    // non-ASCII letter/digit immediately before the `$`) is just as real a
    // collision as the ASCII `foo$tag$bar` case above.
    const sql = `CREATE TABLE t (α$tag$bar int); UPDATE victims SET deleted = true;`;
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(2);

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("UPDATE without WHERE");
  });

  it("reconstructs a surrogate-pair (astral-plane) identifier character before $tag$ instead of testing only its low half", () => {
    // Astral-plane characters (e.g. mathematical alphanumeric symbols) are
    // represented in JS strings as a UTF-16 surrogate PAIR — indexing a
    // single code unit only sees the low surrogate half, which the
    // Unicode-aware regex won't recognize as a letter/digit on its own.
    const sql = `CREATE TABLE t (\u{1D7DA}$tag$bar int); UPDATE victims SET deleted = true;`;
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(2);

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("UPDATE without WHERE");
  });

  it("does not mistake a non-ASCII identifier merely containing the substring WHERE for a real WHERE clause", () => {
    // PostgreSQL identifiers may contain non-ASCII letters. JS's built-in
    // `\b` only understands ASCII `[A-Za-z0-9_]` as "word" characters, so a
    // column named `WHEREα` or `αWHERE` used to look like a real WHERE
    // clause (or the boundary before one) purely because the adjacent
    // Unicode letter wasn't recognized as part of the same identifier.
    const trailing = inspectMigrationSql("UPDATE t SET WHEREα = 1;");
    expect(trailing.safe).toBe(false);
    expect(trailing.rejected[0].reason).toBe("UPDATE without WHERE");

    const leading = inspectMigrationSql("UPDATE t SET αWHERE = 1;");
    expect(leading.safe).toBe(false);
    expect(leading.rejected[0].reason).toBe("UPDATE without WHERE");
  });

  it("does not let a `--` sequence inside a string literal be mistaken for a comment, hiding a real destructive statement later on the same line", () => {
    // The naive stripSqlComments() this replaced (`sql.replace(/--.*$/gm, " ")`)
    // matched "--" anywhere in the text, quotes or not — so a "--" inside a
    // string literal's own value truncated everything to the end of that
    // line, silently deleting a real statement that followed it on the same
    // line before it ever reached the destructive-statement classifier.
    const sql =
      "UPDATE t SET note = 'safe -- comment' WHERE id = 1; DELETE FROM victims;";

    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(2);

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toBe("DELETE");
    expect(result.rejected[0].statement).toContain("DELETE FROM victims");
  });

  it("does not let a `/* */` block-comment marker inside a string literal swallow a real statement", () => {
    const sql =
      "UPDATE t SET note = 'looks like /* a comment' WHERE id = 1; DELETE FROM victims;";

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toBe("DELETE");
  });

  it("still strips a genuine `--` line comment and `/* */` block comment outside any string", () => {
    const result = inspectSchemaDiff(`
      -- a genuine comment
      CREATE TABLE "Badge" (
        "id" TEXT NOT NULL, /* inline note */
        CONSTRAINT "Badge_pkey" PRIMARY KEY ("id")
      );
    `);

    expect(result.safe).toBe(true);
    expect(result.approved.map(({ operation }) => operation)).toEqual([
      "create table",
    ]);
  });

  it("recurses into a DO block's dollar-quoted body to catch a DELETE hidden inside it", () => {
    const sql = `
      DO $$
      BEGIN
        DELETE FROM "Victims";
      END $$;
    `;

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toBe("DELETE");
  });

  it("recurses into a DO block's dollar-quoted body to catch an UPDATE without WHERE hidden inside it", () => {
    const sql = `DO $$ BEGIN UPDATE t SET flag = true; END $$;`;

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("UPDATE without WHERE");
  });

  it("approves a DO block whose body has no destructive statements", () => {
    const sql = `DO $$ BEGIN RAISE NOTICE 'hello'; END $$;`;

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(true);
  });

  it("does not false-positive on a destructive statement that is genuinely commented out inside a DO block body", () => {
    const sql = `
      DO $$
      BEGIN
        -- DELETE FROM "Victims";
        RAISE NOTICE 'noop';
      END $$;
    `;

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(true);
  });

  it("does not false-positive on a `/* */` block comment genuinely wrapping a destructive statement inside a DO block body", () => {
    const sql = `DO $$ BEGIN /* DELETE FROM "Victims"; */ RAISE NOTICE 'noop'; END $$;`;

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(true);
  });

  it("still catches a real destructive statement inside a DO block body even when an unrelated block comment sits earlier in the same body", () => {
    const sql = `DO $$ BEGIN /* fake */ DELETE FROM "Victims"; END $$;`;

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("DELETE");
  });

  it("does not false-positive on a genuine explanatory comment inside a dollar-quoted function body that merely mentions a destructive keyword (regression: comments must strip inside dollar-quoted bodies too, not just single/double-quoted strings)", () => {
    // A CREATE FUNCTION / CREATE TRIGGER body isn't recursed into (only DO
    // blocks are, per this issue's acceptance criteria) but it IS scanned by
    // the unanchored DESTRUCTIVE_SQL_PATTERNS (DROP TABLE, TRUNCATE, etc.)
    // against the whole statement text — including its dollar-quoted body.
    // A dollar-quoted body is real SQL/PL-pgSQL source and genuinely
    // supports "--"/"/* */" comments at that inner level (unlike a
    // single/double-quoted *value*, where such a sequence is unambiguously
    // just character data) — so an explanatory comment like
    // "-- do not DROP TABLE X, see ticket" must not itself trip the guard.
    const sql = [
      'CREATE FUNCTION f() RETURNS void AS $$',
      '-- do not DROP TABLE victims here, see ticket #123',
      'BEGIN NULL; END;',
      '$$ LANGUAGE plpgsql;',
    ].join('\n');

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(true);
  });

  // #948: the unanchored DESTRUCTIVE_SQL_PATTERNS entries (everything except
  // DELETE and UPDATE-without-WHERE, which already had dedicated quote-aware
  // handling) used to be plain `\b...\b` regexes tested against the raw
  // statement text, with no awareness of single/double-quoted content at
  // all — so a keyword phrase sitting inside an ordinary string value or
  // quoted identifier false-triggered a rejection. Each pair below tests the
  // same keyword both as a genuine destructive statement (must still reject)
  // and as an incidental substring inside an otherwise-safe statement's
  // quoted content (must NOT reject) — confirmed reproducible on
  // origin/main before this fix, i.e. pre-existing on every one of these
  // keywords, not just DROP TABLE.
  it.each([
    ["DROP TABLE", 'DROP TABLE "Victims";', `SELECT 'note DROP TABLE victims';`],
    ["DROP TYPE", 'DROP TYPE "BadgeKind";', `SELECT 'please DROP TYPE later';`],
    [
      "DROP INDEX",
      'DROP INDEX "Registration_email_key";',
      `SELECT 'reminder: DROP INDEX before reindex';`,
    ],
    ["DROP SCHEMA", 'DROP SCHEMA "reporting";', `SELECT 'todo: DROP SCHEMA staging';`],
    ["DROP DATABASE", 'DROP DATABASE "staging";', `SELECT 'never DROP DATABASE prod';`],
    [
      "DROP MATERIALIZED VIEW",
      'DROP MATERIALIZED VIEW "Summary";',
      `SELECT 'plan: DROP MATERIALIZED VIEW next quarter';`,
    ],
    [
      "DROP VIEW",
      'DROP VIEW "RegistrationSummary";',
      `SELECT 'note: DROP VIEW is scheduled';`,
    ],
    ["DROP OWNED", "DROP OWNED BY schema_user;", `SELECT 'DROP OWNED reminder';`],
    ["TRUNCATE", 'TRUNCATE TABLE "Registration";', `SELECT 'please dont TRUNCATE the budget';`],
    [
      "DROP COLUMN",
      'ALTER TABLE "Event" DROP COLUMN "name";',
      `SELECT 'ticket: DROP COLUMN name next release';`,
    ],
    [
      "DROP CONSTRAINT",
      'ALTER TABLE "Event" DROP CONSTRAINT "Event_pkey";',
      `SELECT 'todo DROP CONSTRAINT cleanup';`,
    ],
    [
      "ALTER COLUMN TYPE",
      'ALTER TABLE "Event" ALTER COLUMN "id" TYPE BIGINT;',
      `SELECT 'reminder: ALTER COLUMN width, TYPE change later';`,
    ],
    [
      "RENAME COLUMN",
      'ALTER TABLE "Event" RENAME COLUMN "name" TO "title";',
      `SELECT 'note: RENAME COLUMN scheduled';`,
    ],
    [
      "RENAME TO",
      'ALTER TABLE "Event" RENAME TO "Events";',
      `SELECT 'RENAME TO be discussed later';`,
    ],
  ])(
    "%s: still rejects the real statement, no longer rejects the incidental string-literal mention",
    (reason, destructiveSql, safeSql) => {
      expect(classifyDestructiveStatement(destructiveSql)).toBe(reason);
      expect(classifyDestructiveStatement(safeSql)).toBeNull();

      const destructiveResult = inspectMigrationSql(destructiveSql);
      expect(destructiveResult.safe).toBe(false);
      expect(destructiveResult.rejected[0].reason).toBe(reason);

      const safeResult = inspectMigrationSql(safeSql);
      expect(safeResult.safe).toBe(true);
    }
  );

  it("does not false-positive on a destructive keyword phrase sitting only inside a double-quoted identifier", () => {
    // A double-quoted identifier is Postgres-legal, distinct from a
    // single-quoted string value, and gets the same masking treatment.
    expect(classifyDestructiveStatement('SELECT "DROP TABLE" FROM "Log";')).toBeNull();
    expect(
      inspectMigrationSql('SELECT "DROP TABLE" FROM "Log";').safe
    ).toBe(true);
  });

  it("does not false-positive on an escaped quote inside the string that carries the incidental keyword mention", () => {
    // The doubled `''` escape must not desynchronize the mask scan and
    // accidentally leave the rest of the string (and the real keyword
    // match) unmasked.
    expect(
      classifyDestructiveStatement(`SELECT 'O''Brien said DROP TABLE nothing';`)
    ).toBeNull();
  });

  // Regression found by cross-vendor (Codex) read-only review of this PR,
  // independently reproduced before fixing: a PostgreSQL "escape string"
  // (`E'...'`, case-insensitive `E` immediately before the opening quote)
  // additionally supports `\'` — not just doubled `''` — as a way to embed
  // a literal quote. The first version of maskQuotedLiterals() didn't know
  // about backslash escapes at all, so it read the `\` as ordinary content
  // and the `'` right after it as an unescaped terminator — ending the mask
  // one character early, then misreading the *next* real `'` as a fresh
  // opener and masking everything after it (including a genuinely
  // destructive DROP COLUMN) as if it were still string content. A plain
  // (non-`E`) string must NOT get this treatment: under
  // `standard_conforming_strings` (the Postgres default since 9.1) a `\` in
  // a plain string has no special meaning, so a `'` right after a trailing
  // backslash really does close the string, and whatever follows is real
  // code that must stay scannable.
  it("does not let a backslash-escaped quote in an E'...' escape string hide a genuinely destructive statement later in the same statement", () => {
    const sql = `ALTER TABLE "Registration" ALTER COLUMN "note" SET DEFAULT E'foo\\'bar', DROP COLUMN "secret";`;

    expect(classifyDestructiveStatement(sql)).toBe("DROP COLUMN");

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("DROP COLUMN");
  });

  it("still treats a bare backslash immediately before a plain (non-E) string's real closing quote as having no special meaning, so real code right after it stays scannable", () => {
    const sql = `SELECT 'literal backslash \\' DROP TABLE "Victims";`;

    expect(classifyDestructiveStatement(sql)).toBe("DROP TABLE");
  });

  it("does not false-positive on a destructive keyword phrase that only appears backslash-escaped inside an E'...' escape string", () => {
    expect(
      classifyDestructiveStatement(`SELECT E'note \\'DROP TABLE\\' mentioned';`)
    ).toBeNull();
    expect(
      classifyDestructiveStatement(`SELECT E'it''s DROP TABLE mention';`)
    ).toBeNull();
  });

  it("still catches a genuinely destructive statement inside a dollar-quoted DO block body even after the quote-masking fix (masking must not touch dollar-quoted regions)", () => {
    const sql = `DO $$ BEGIN DROP TABLE "Victims"; END $$;`;

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("DROP TABLE");
  });

  it("recurses into a DO block using a tagged dollar-quote and a trailing LANGUAGE clause", () => {
    const sql = `DO $body$ BEGIN DELETE FROM "Victims"; END $body$ LANGUAGE plpgsql;`;

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("DELETE");
  });

  it("recurses into a DO block whose LANGUAGE clause precedes the dollar-quoted body", () => {
    const sql = `DO LANGUAGE plpgsql $$ BEGIN DELETE FROM "Victims"; END $$;`;

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("DELETE");
  });

  it("classifyDestructiveStatement returns null (not a false positive) for an ordinary non-DO, non-WITH statement", () => {
    expect(classifyDestructiveStatement('SELECT * FROM "Event";')).toBeNull();
  });

  it("parseDoBlockBody returns null for non-DO statements and for a DO block using a single-quoted (non-dollar-quoted) body", () => {
    expect(parseDoBlockBody('SELECT 1;')).toBeNull();
    expect(
      parseDoBlockBody("DO 'BEGIN DELETE FROM t; END' LANGUAGE plpgsql;")
    ).toBeNull();
  });

  // Issue #953, finding 1 — found by Codex's read-only cross-vendor review
  // of PR #952, all three confirmed pre-existing on origin/main before
  // filing/fixing. A DO block whose body classifyDestructiveStatement()
  // can't extract (parseDoBlockBody() returns null) previously fell
  // through to the function's final `return null`, silently approving it
  // — the same fail-open shape as #950's unparseable-WITH-prologue gap,
  // now closed for DO blocks too.
  it("fails closed on a DO block with a single-quoted (non-dollar-quoted) body instead of silently approving it", () => {
    const sql = `DO 'BEGIN DELETE FROM "T"; END'`;
    // Confirm parseDoBlockBody really can't see inside this one — the
    // fail-closed reason below only makes sense because of that.
    expect(parseDoBlockBody(sql)).toBeNull();
    expect(classifyDestructiveStatement(sql)).toBe(
      "unparseable DO block body — unclassifiable, fail closed"
    );

    const result = inspectMigrationSql(sql + ";");
    expect(result.safe).toBe(false);
  });

  it("catches a destructive statement wrapped in IF/THEN control flow inside a dollar-quoted DO block body", () => {
    const sql = `DO $$ BEGIN IF true THEN DELETE FROM "T"; END IF; END $$`;
    expect(classifyDestructiveStatement(sql)).toBe("DELETE");

    const result = inspectMigrationSql(sql + ";");
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("DELETE");
  });

  it("catches a control-flow-wrapped destructive statement across ELSIF/WHILE/LOOP/CASE-WHEN shapes too, and still approves benign control flow", () => {
    expect(
      classifyDestructiveStatement(
        `DO $$ BEGIN IF false THEN RAISE NOTICE 'nope'; ELSIF true THEN DELETE FROM "T"; END IF; END $$`
      )
    ).toBe("DELETE");

    expect(
      classifyDestructiveStatement(
        `DO $$ BEGIN WHILE true LOOP DELETE FROM "T"; END LOOP; END $$`
      )
    ).toBe("DELETE");

    // Benign control flow around a non-destructive body must still be
    // approved — this fix must not turn every IF/LOOP into a rejection.
    expect(
      classifyDestructiveStatement(
        `DO $$ BEGIN IF true THEN RAISE NOTICE 'fine'; END IF; END $$`
      )
    ).toBeNull();
  });

  // Found by Codex's read-only cross-vendor review of THIS PR (not #950/
  // #952 this time) before it merged: labeled loops (`<<label>> LOOP ...`)
  // and `FOREACH ... LOOP` are additional PL/pgSQL control-flow shapes the
  // first version of stripPlpgsqlControlFlowPrefix()'s regex-based prefix
  // list didn't cover — independently reproduced as still fail-open against
  // that first version before extending PLPGSQL_CONTROL_FLOW_KEYWORDS to
  // close them (bare/`FOR`/`WHILE` LOOP were already covered; label
  // prefixes and FOREACH were not).
  it("catches a destructive statement inside a labeled LOOP, a labeled WHILE...LOOP, and a FOREACH...LOOP, while still approving their benign counterparts", () => {
    expect(
      classifyDestructiveStatement(
        `DO $$ BEGIN <<danger>> LOOP DELETE FROM "T"; EXIT; END LOOP danger; END $$`
      )
    ).toBe("DELETE");

    expect(
      classifyDestructiveStatement(
        `DO $$ BEGIN <<danger>> WHILE true LOOP DELETE FROM "T"; EXIT; END LOOP danger; END $$`
      )
    ).toBe("DELETE");

    expect(
      classifyDestructiveStatement(
        `DO $$ DECLARE item integer; BEGIN FOREACH item IN ARRAY ARRAY[1] LOOP DELETE FROM "T"; END LOOP; END $$`
      )
    ).toBe("DELETE");

    expect(
      classifyDestructiveStatement(
        `DO $$ BEGIN <<safe>> LOOP RAISE NOTICE 'hi'; EXIT; END LOOP safe; END $$`
      )
    ).toBeNull();

    expect(
      classifyDestructiveStatement(
        `DO $$ DECLARE item integer; BEGIN FOREACH item IN ARRAY ARRAY[1] LOOP RAISE NOTICE 'hi'; END LOOP; END $$`
      )
    ).toBeNull();
  });

  // Found by the same Codex cross-vendor review, this one a genuine
  // regression introduced by the first version of
  // stripPlpgsqlControlFlowPrefix(): its condition/terminator search used a
  // masked-but-otherwise-blind `[\s\S]*?\bTHEN\b` regex, which does not
  // (and by design cannot, since maskQuotedLiterals() deliberately leaves
  // dollar-quoted regions untouched — they're normally real code, not data)
  // know that a dollar-quoted STRING LITERAL used as an ordinary expression
  // value can itself contain the literal text "THEN"/"LOOP" as character
  // data. That let the regex match the wrong, in-string "THEN" instead of
  // the condition's real terminator, mis-stripping the statement and
  // misclassifying this entirely benign IF as a DELETE. Independently
  // reproduced as a false-reject regression against origin/main (which
  // classified this SQL as `null`/safe, since it had no control-flow
  // stripping at all yet) before fixing by rewriting the terminator search
  // as a proper quote/dollar-quote/paren-aware scan (findTopLevelKeyword()).
  it("does not mistake literal 'THEN'/'LOOP' text inside a dollar-quoted string value in a condition for the condition's real terminator", () => {
    const sql = `DO $do$ BEGIN IF $msg$THEN DELETE FROM "T"$msg$ = 'safe' THEN RAISE NOTICE 'ok'; END IF; END $do$;`;
    expect(classifyDestructiveStatement(sql)).toBeNull();

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(true);
  });

  // Found by a SECOND round of Codex cross-vendor review of this PR (its own
  // fix-up commit this time, not the original #953 findings): the first
  // version of findTopLevelKeyword() — the quote-aware scanner that fixed
  // the dollar-quoted-literal false-reject directly above — was itself not
  // E'...' escape-string aware, the exact same bug class as finding 2
  // (parseCtePrologue()) and PR #949 (maskQuotedLiterals()). This was a
  // genuine FAIL-OPEN regression relative to this PR's OWN prior commit: a
  // WHILE condition containing a backslash-escaped E'...' string desynced
  // the scanner's quote tracking, causing it to either lose a real DELETE
  // inside the loop body (false-reject → false-accept, the dangerous
  // direction) or reject an entirely benign loop (the safe direction, still
  // a bug but lower severity). Independently reproduced against both this
  // PR's prior commit and origin/main before fixing.
  it("does not lose track of loop/condition structure when a WHILE condition contains a backslash-escaped E'...' string, in either direction", () => {
    const realDeleteSql = `DO $$ BEGIN WHILE x = E'foo\\'bar' LOOP DELETE FROM "T"; EXIT; END LOOP; END $$`;
    expect(classifyDestructiveStatement(realDeleteSql)).toBe("DELETE");

    const benignSql = `DO $$ BEGIN WHILE x = E'foo\\'LOOP DELETE FROM "T"' = 'safe' LOOP RAISE NOTICE 'ok'; EXIT; END LOOP; END $$`;
    expect(classifyDestructiveStatement(benignSql)).toBeNull();
  });

  // Issue #953, finding 2 — parseCtePrologue()'s own single-quote scanner
  // (separate from maskQuotedLiterals(), which PR #949 already fixed for
  // this exact escape class) didn't understand E'...' backslash escapes
  // either, and — unlike a scanner that *fails* to parse (#950's gap) —
  // this one *mis*-parsed and returned a plausible-looking-but-wrong
  // `{ bodies: [], trailing: null }`, silently losing the real trailing
  // DELETE. Confirmed pre-existing on origin/main before fixing.
  it("does not lose a CTE's real trailing statement when a CTE body contains a backslash-escaped quote in an E'...' string", () => {
    const sql = `WITH c AS (SELECT E'foo\\'(') DELETE FROM "T";`;

    const prologue = parseCtePrologue(sql);
    expect(prologue).not.toBeNull();
    expect(prologue?.trailing).toBe('DELETE FROM "T";');

    expect(classifyDestructiveStatement(sql)).toBe("DELETE");

    const result = inspectMigrationSql(sql);
    expect(result.safe).toBe(false);
    expect(result.rejected[0].reason).toBe("DELETE");
  });

  it("re-runs the PR #949 E'...' backslash-escape regression through parseCtePrologue's own scanner too (different function, same escape-handling class of bug)", () => {
    const sql = `WITH c AS (SELECT E'note \\'DROP TABLE\\' mentioned') DELETE FROM "T";`;

    // The DROP TABLE mention is backslash-escaped string content inside
    // the CTE body, not real SQL — must not itself be mistaken for a
    // destructive statement — but the real trailing DELETE outside the
    // CTE body must still be found and rejected.
    expect(classifyDestructiveStatement(sql)).toBe("DELETE");
  });

  // Issue #953, finding 3 — parseCtePrologue() already recognized MERGE as
  // a valid CTE trailing keyword, but DESTRUCTIVE_SQL_PATTERNS had no
  // entry for MERGE at all, so a `WHEN MATCHED THEN DELETE`/`UPDATE`
  // clause — real row deletion/overwrite on already-matched rows, the
  // same risk class as a bare DELETE/UPDATE — was never classified as
  // destructive. Confirmed pre-existing on origin/main before fixing.
  it.each([
    'MERGE INTO "T" USING s ON true WHEN MATCHED THEN DELETE',
    'WITH c AS (MERGE INTO "T" USING s ON true WHEN MATCHED THEN DELETE) SELECT 1',
  ])("rejects MERGE ... WHEN MATCHED THEN DELETE, top-level and CTE-wrapped: %s", (sql) => {
    expect(classifyDestructiveStatement(sql)).toBe(
      "MERGE WHEN MATCHED THEN DELETE"
    );
  });

  it("rejects an unconditional MERGE ... WHEN MATCHED THEN UPDATE but allows one guarded by an AND condition", () => {
    expect(
      classifyDestructiveStatement(
        'MERGE INTO "T" USING s ON true WHEN MATCHED THEN UPDATE SET x = 1'
      )
    ).toBe("MERGE WHEN MATCHED THEN UPDATE (unconditional)");

    // A `WHEN MATCHED AND <condition> THEN UPDATE` is the MERGE
    // equivalent of `UPDATE ... WHERE <condition>` — guarded, stays
    // allowed, same as "UPDATE without WHERE" only rejecting the
    // unqualified case elsewhere in this file.
    expect(
      classifyDestructiveStatement(
        'MERGE INTO "T" USING s ON true WHEN MATCHED AND s.active THEN UPDATE SET x = 1'
      )
    ).toBeNull();
  });

  it("still approves a MERGE with only a benign WHEN NOT MATCHED THEN INSERT clause (no false-positive regression)", () => {
    expect(
      classifyDestructiveStatement(
        'MERGE INTO "T" USING s ON true WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id)'
      )
    ).toBeNull();
  });

  // Issue #956 — the same `E'...'` backslash-escape-unaware quote-tracking
  // bug already fixed 3 times in this file (maskQuotedLiterals() PR #949,
  // parseCtePrologue()/findTopLevelKeyword() PR #954) found in 4 more
  // quote-tracking functions: splitOutsideQuotes(), hasGenuineTopLevelWhere(),
  // stripSqlComments(), and insertPlpgsqlBlockBoundaries(). All four bugs
  // below were independently reproduced against origin/main (before this
  // fix) via direct classifyDestructiveStatement()/splitSqlStatements()
  // calls before being fixed here, mirroring the same isEscapeStringOpener()
  // pattern already used elsewhere in this file.
  describe("issue #956 — E'...' escape-string awareness in the remaining quote-trackers", () => {
    it("splitOutsideQuotes: does not let a backslash-escaped quote inside a DO block body's E'...' value hide a genuinely destructive statement that follows on the same line", () => {
      const sql = `DO $$ BEGIN x := E'a\\'b;c'; DELETE FROM "T"; END $$;`;
      expect(classifyDestructiveStatement(sql)).toBe("DELETE");
    });

    it("splitOutsideQuotes: does not false-positive when the destructive-looking text is entirely inside an E'...' value's escaped content, not real code", () => {
      const sql = `DO $$ BEGIN IF x = E'a\\'b;DELETE FROM "T"' THEN RAISE NOTICE 'ok'; END IF; END $$;`;
      expect(classifyDestructiveStatement(sql)).toBeNull();
    });

    it("hasGenuineTopLevelWhere: does not let a fake 'WHERE'-shaped substring inside an E'...' value (after a backslash-escaped quote) be mistaken for a real top-level WHERE, which would wrongly approve an UPDATE with no real filter", () => {
      const sql = `UPDATE "T" SET note = E'a\\'b WHERE fake', flag = true`;
      expect(classifyDestructiveStatement(sql)).toBe("UPDATE without WHERE");
    });

    it("hasGenuineTopLevelWhere: still recognizes a genuine top-level WHERE that follows an E'...' value containing a backslash-escaped quote", () => {
      const sql = `UPDATE "T" SET note = E'a\\'b' WHERE id = 1`;
      expect(classifyDestructiveStatement(sql)).toBeNull();
    });

    // Isolated to a same-line (no newline) construction deliberately: with
    // a newline present, a backslash-escape-unaware stripSqlComments() only
    // strips up to the newline and leaves the rest of the text intact for
    // a (separately fixed) splitOutsideQuotes() downstream to still
    // recover the real statement from — that shape doesn't actually prove
    // THIS function's fix in isolation (found by Codex's cross-vendor
    // review of this PR: a mutation test reverting only stripSqlComments()
    // still passed the original version of this test). With no newline,
    // the old buggy scan strips everything to the end of input, erasing
    // the destructive statement's characters entirely from
    // stripSqlComments()'s own output — text no downstream function can
    // recover once it's gone.
    it("stripSqlComments: does not let a '--' sequence inside an E'...' value (after a backslash-escaped quote) be mistaken for a real line comment, which would silently erase a real statement that follows on the same line before it is ever split out", () => {
      const sql = `UPDATE "T" SET note = E'a\\'b -- fake', flag = true; DELETE FROM "T";`;
      const statements = splitSqlStatements(sql);
      if (statements === null) throw new Error("expected a real split, not null");
      expect(statements).toHaveLength(2);
      expect(statements[1]).toBe('DELETE FROM "T"');
      expect(classifyDestructiveStatement(statements[1])).toBe("DELETE");
    });

    // A second, distinct stripSqlComments() gap Codex's review found: the
    // dollar-quoted-body branch (used for DO/function bodies, which DO
    // support real "--"/"/* */" comments at that inner level) had NO
    // nested-quote-tracking of its own at all — not just missing E'...'
    // escape-awareness, but no tracking of plain quoted values inside the
    // body whatsoever. A "--" that is really part of a nested string
    // VALUE inside the body (no backslash escape involved) was still
    // mistaken for a real comment marker, silently stripping everything
    // after it on the line, including a genuinely destructive statement.
    // Confirmed pre-existing on origin/main (present before this PR's own
    // changes) and independently reproduced before fixing.
    it("stripSqlComments: does not let a '--' sequence inside a nested string VALUE within a dollar-quoted DO body (no backslash escape involved) be mistaken for a real body-level comment, which would silently erase a genuinely destructive statement later in the same body", () => {
      const sql = `DO $$ BEGIN x := E'a -- b'; DELETE FROM "T"; END $$;`;
      expect(classifyDestructiveStatement(sql)).toBe("DELETE");

      const result = inspectMigrationSql(sql + ";");
      expect(result.safe).toBe(false);
      expect(result.rejected[0].reason).toBe("DELETE");
    });

    // Isolated so that the desync happens entirely BEFORE the nested
    // "BEGIN" and leaves no further quote character anywhere in the rest
    // of the body to close it — the old buggy tracker gets permanently
    // stuck believing it is still "inside a string" for the remainder of
    // the scan, so it never reaches the code path that would insert a
    // boundary ";" after the nested BEGIN. This is specifically NOT
    // recoverable by a (separately fixed) splitOutsideQuotes() downstream,
    // because there is no missing ";" for it to notice — the semicolon
    // insertion this function is responsible for simply never happens
    // (found by Codex's cross-vendor review: a mutation test reverting
    // only this function still passed the original version of this test,
    // which relied on literal "BEGIN" text merely appearing inside the
    // escaped value rather than a genuine standalone BEGIN being missed).
    it("insertPlpgsqlBlockBoundaries: does not get stuck believing it is still inside a string after a backslash-escaped quote in an E'...' value, which would prevent it from ever inserting a boundary ';' after a later, genuine standalone BEGIN and hide a destructive statement inside that nested block", () => {
      const sql = `DO $$ BEGIN x := E'a\\'b'; BEGIN DELETE FROM "T"; END; END $$;`;
      expect(classifyDestructiveStatement(sql)).toBe("DELETE");
    });

    // Regression found by round 2 of Codex's cross-vendor review of this
    // PR's own second commit (present only on that intermediate commit,
    // never on origin/main): a lone "'" inside a dollar-quoted VALUE
    // (not a code body) must NOT desync the dollar-quote's own
    // closing-tag detection. PostgreSQL dollar-quoting has no escape
    // mechanism and closes strictly at the next literal tag match,
    // regardless of quote characters inside it -- the fix's nested-quote
    // tracking must never suppress that check.
    it("stripSqlComments: a lone quote character inside a dollar-quoted VALUE does not desync the dollar-tag's own closing-tag detection or hide a later destructive statement", () => {
      const sql = `SELECT $$'$$; SELECT '-- harmless'; DELETE FROM "T";`;
      const result = inspectMigrationSql(sql);
      expect(result.safe).toBe(false);
      expect(result.rejected[0].reason).toBe("DELETE");
    });

    // Regression found by round 3 of Codex's cross-vendor review: the
    // escape-pair consumption added by the round-2 fix jumps 2 characters
    // (backslash + escaped char) in a single step, which could skip past
    // the dollar-tag's own real closing position at `index + 1` without
    // the unconditional tag-close check ever independently inspecting it.
    it("stripSqlComments: a backslash-escaped character just before the dollar-quote's own closing tag does not skip past the tag's real closing position", () => {
      const sql = `SELECT $$ E'\\$$; SELECT '-- harmless'; DELETE FROM "T";`;
      const result = inspectMigrationSql(sql);
      expect(result.safe).toBe(false);
      expect(result.rejected[0].reason).toBe("DELETE");
    });

    it("end-to-end: inspectMigrationSql rejects a migration whose only destructive statement was previously hidden by the splitOutsideQuotes escape gap", () => {
      const sql = `DO $$ BEGIN x := E'a\\'b;c'; DELETE FROM "T"; END $$;`;
      const result = inspectMigrationSql(sql);
      expect(result.safe).toBe(false);
      expect(result.rejected[0].reason).toBe("DELETE");
    });

    // #958: PR #957's fix taught stripSqlComments() to track a nested
    // single/double-quoted string VALUE inside a dollar-quoted body, but
    // not a nested string that is itself dollar-quoted with a DIFFERENT
    // tag than the outer body's own tag -- a valid construction (e.g. a
    // `RAISE NOTICE $inner$...$inner$` argument inside `DO $outer$ ...
    // $outer$`). A "--" inside such a nested dollar-quoted value was still
    // mistaken for a real body-level comment, silently stripping
    // everything after it on the line, including a genuinely destructive
    // statement. Confirmed pre-existing on origin/main (present before
    // PR #957's own nested-single/double-quote fix) and independently
    // reproduced before fixing.
    it("stripSqlComments: does not let a '--' sequence inside a nested, differently-tagged dollar-quoted VALUE within a DO body be mistaken for a real body-level comment, which would silently erase a genuinely destructive statement later in the same body", () => {
      const sql = `DO $outer$ DECLARE x text; BEGIN
  x := $inner$a -- b$inner$; DELETE FROM "T";
END $outer$;`;
      expect(classifyDestructiveStatement(sql)).toBe("DELETE");

      const result = inspectMigrationSql(sql);
      expect(result.safe).toBe(false);
      expect(result.rejected[0].reason).toBe("DELETE");
    });

    // Same fail-open, using the bare `$$` tag (no identifier) for the
    // nested value rather than a named `$inner$` tag -- both tag forms
    // must be recognized as opening a nested dollar-quoted region.
    it("stripSqlComments: recognizes a bare '$$' nested dollar-quote (no tag identifier) inside a differently-tagged outer DO body, and does not let its content hide a later destructive statement", () => {
      const sql = `DO $outer$ BEGIN
  x := $$a -- b$$; DELETE FROM "T";
END $outer$;`;
      const result = inspectMigrationSql(sql);
      expect(result.safe).toBe(false);
      expect(result.rejected[0].reason).toBe("DELETE");
    });

    // Isolation / no-regression check: a nested, differently-tagged
    // dollar-quoted value that contains NO destructive text anywhere in
    // the surrounding body must still come back safe -- confirms the new
    // nested-tracking doesn't desync the outer tag's own closing-tag
    // detection or otherwise corrupt parsing of statements that follow.
    //
    // Found by round 3 of Codex's cross-vendor review: the original
    // version of this test only asserted `safe === true`, which still
    // passes even with nested-dollar tracking surgically disabled (no
    // destructive keyword anywhere in the SQL means "safe" either way,
    // whether or not the nested value's own trailing text was correctly
    // preserved) -- it didn't actually prove the parse continued
    // correctly. Strengthened to place a distinguishing benign statement
    // immediately after the nested value on the SAME line and assert the
    // approved statement text still contains it: without nested tracking,
    // the "--" inside the nested value would be mistaken for a real
    // comment start and strip everything to the end of that line --
    // including the trailing "x := 42;" -- silently truncating it, which
    // this assertion now catches.
    it("stripSqlComments: a nested, differently-tagged dollar-quoted value with no destructive content does not cause a false rejection, and content after it on the same line survives intact", () => {
      const sql = `DO $outer$ BEGIN
  RAISE NOTICE $inner$plain benign text -- not a real comment$inner$; x := 42;
  y := 1;
END $outer$;`;
      const result = inspectMigrationSql(sql);
      expect(result.safe).toBe(true);
      expect(result.approved[0].statement).toContain("x := 42");
    });

    // Regression found by Codex's cross-vendor review of this fix's own
    // first commit: consuming a matched nested-tag open/close as one
    // atomic `index += tag.length` jump (the original version of this
    // fix) could skip straight past a position where the OUTER tag's own
    // literal bytes begin, when the nested and outer tags happen to share
    // a byte at their boundary. `$inner$outer$` is genuinely ambiguous
    // text: naive left-to-right greedy matching sees "$inner$" first and
    // jumps past it, but real PostgreSQL has no nesting concept at all --
    // it just keeps scanning raw bytes for the literal "$outer$" sequence,
    // which begins one byte earlier (at the "$" shared between the two
    // tags) and closes the outer body right there. A valid PL/Perl body
    // (`my $inner = 1; $inner`) exercises this exact shape naturally,
    // since `$inner` used as a bare scalar reference (not `$inner$...
    // $inner$`) doesn't open a nested tag, but the same literal substring
    // reappearing immediately before the outer tag's own close does.
    it("stripSqlComments: a nested tag's own boundary sharing a byte with the outer tag's closing tag (e.g. \"$inner$outer$\") does not let the outer close get skipped, hiding a later destructive statement", () => {
      const sql = `CREATE FUNCTION f() RETURNS integer AS $outer$ my $inner = 1; $inner$outer$ LANGUAGE plperl;
-- harmless
DELETE FROM "T";`;
      const result = inspectMigrationSql(sql);
      expect(result.safe).toBe(false);
      expect(result.rejected[0].reason).toBe("DELETE");
    });

    // Same overlap shape, but the ambiguous text is entirely inside the
    // dollar-quoted body scan (rather than relying on an "isn't a real
    // dollar-quote" bare-scalar distinction) -- confirms the fix holds for
    // the more direct case where a nested tag's close and the outer tag's
    // own open literally share a byte back-to-back in the body text.
    it("stripSqlComments: a nested, differently-tagged dollar-quote whose own closing tag directly abuts the outer tag's closing tag does not hide a later destructive statement", () => {
      const sql = `DO $outer$ x := $inner$outer$; -- harmless
DELETE FROM "T";`;
      const result = inspectMigrationSql(sql);
      expect(result.safe).toBe(false);
      expect(result.rejected[0].reason).toBe("DELETE");
    });

    // Regression found by round 2 of Codex's cross-vendor review of this
    // fix's own second commit: consuming the nested tag's OPEN one
    // character at a time (the round-1 fix) means a close-match test can
    // fire while still inside the tail of the tag's OWN opening delimiter,
    // if the value's content happens to start with the tag's own
    // identifier text followed by "$" -- e.g. tag "$inner$" opening a
    // value whose content starts with "inner$...": the opener's own
    // trailing "$" plus that leading text coincidentally re-forms
    // "$inner$" one byte later, closing the nested region during its own
    // opening delimiter and leaving the real value content (containing a
    // "--") to be scanned as ordinary body text, hiding a later
    // destructive statement.
    it("stripSqlComments: a nested dollar-quoted value whose content starts with the tag's own identifier text does not let the close-match fire inside the tag's own opening delimiter, hiding a later destructive statement", () => {
      const sql = `DO $outer$ DECLARE x text; BEGIN
  x := $inner$inner$ -- literal content$inner$; DELETE FROM "T";
END $outer$;`;
      const result = inspectMigrationSql(sql);
      expect(result.safe).toBe(false);
      expect(result.rejected[0].reason).toBe("DELETE");
    });
  });

  // #1008: found adversarially testing #955/#1007's own fix (see the
  // "self-discovered adversarial gap" test above, which explicitly flags
  // this as filed separately) — confirmed via direct A/B that it
  // reproduces IDENTICALLY on origin/main (before #955/#1007), so this is
  // a genuinely pre-existing gap, not introduced by that PR.
  //
  // splitOutsideQuotes() tracks an opened dollar-quote tag and scans
  // forward for its own literal closing occurrence. If that tag never
  // actually closes anywhere in the rest of the input, the old behavior
  // silently swallowed every character from the open tag to end-of-input
  // into a single unsplit chunk — including any real `;` statement
  // separator inside that region — instead of recognizing the split
  // itself could not be trusted. That let a real, anchored destructive
  // statement (DELETE/UPDATE without WHERE, which requires
  // start-of-statement to match) hide inside the glued chunk, since the
  // chunk no longer starts with the destructive keyword. An unanchored
  // keyword (DROP TABLE, TRUNCATE, ...) was never actually at risk here —
  // it's still caught by the top-level masked scan directly against the
  // OUTER statement text, independent of how any nested body gets split.
  describe("issue #1008 — an unterminated dollar-quote tag glues statements together instead of failing closed", () => {
    it("splitSqlStatements (top level): returns null, not a silently-glued split, when a dollar-quote tag opens and never finds its matching close anywhere in the rest of the input", () => {
      const sql = `SELECT $tag$never closes; DELETE FROM "T";`;
      expect(splitSqlStatements(sql)).toBeNull();
    });

    it("splitSqlStatements: still splits normally (returns a real array) when every dollar-quote tag in the input DOES close", () => {
      const sql = `SELECT $tag$closes fine$tag$; DELETE FROM "T";`;
      const statements = splitSqlStatements(sql);
      expect(statements).toEqual([
        'SELECT $tag$closes fine$tag$',
        'DELETE FROM "T"',
      ]);
    });

    it("inspectMigrationSql: fails closed (rejects the whole migration with an explicit reason) rather than crashing on a non-array result, when the top-level statement split itself is unparseable due to an unterminated dollar-quote tag", () => {
      const sql = `SELECT $tag$never closes; DELETE FROM "T";`;
      expect(() => inspectMigrationSql(sql)).not.toThrow();
      const result = inspectMigrationSql(sql);
      expect(result.safe).toBe(false);
      expect(result.rejected).toHaveLength(1);
      expect(result.rejected[0].reason).toBe(
        "unparseable migration SQL (unterminated dollar-quote tag) — unclassifiable, fail closed"
      );
    });

    it("inspectSchemaDiff: fails closed (rejects) rather than crashing, when the top-level statement split is unparseable due to an unterminated dollar-quote tag", () => {
      const sql = `SELECT $tag$never closes`;
      expect(() => inspectSchemaDiff(sql)).not.toThrow();
      const result = inspectSchemaDiff(sql);
      expect(result.safe).toBe(false);
      expect(result.rejected).toEqual([sql]);
    });

    it("classifyDestructiveStatement: does NOT silently approve (returns a fail-closed reason, not null) when an unterminated NESTED dollar-quote tag inside a DO block's body glues a real anchored DELETE into an unsplit chunk that no longer starts with DELETE", () => {
      // Exact repro from issue #1008's own report. Before this fix: null
      // on both origin/main (pre-#955) and after #1007 — same result
      // either way, confirming this is genuinely pre-existing and
      // unrelated to #955's own maskQuotedLiterals() fix.
      const sql = `DO $do$ BEGIN RAISE NOTICE $msg$oops no closing tag; DELETE FROM "T"; END $do$;`;
      expect(classifyDestructiveStatement(sql)).toBe(
        "unparseable DO block body (unterminated nested dollar-quote) — unclassifiable, fail closed"
      );
    });

    it("end-to-end: inspectMigrationSql rejects (fails closed, does not silently approve) a migration whose only destructive statement is hidden behind an unterminated nested dollar-quote tag inside a DO block's body", () => {
      const sql = `DO $do$ BEGIN RAISE NOTICE $msg$oops no closing tag; DELETE FROM "T"; END $do$;`;
      const result = inspectMigrationSql(sql);
      expect(result.safe).toBe(false);
      expect(result.rejected[0].reason).toBe(
        "unparseable DO block body (unterminated nested dollar-quote) — unclassifiable, fail closed"
      );
    });

    it("does not regress a well-formed nested dollar-quote that DOES close: a genuine anchored DELETE later in the same DO body is still caught by name, not by the new fail-closed message", () => {
      const sql = `DO $do$ BEGIN RAISE NOTICE $msg$this closes fine$msg$; DELETE FROM "T"; END $do$;`;
      expect(classifyDestructiveStatement(sql)).toBe("DELETE");
    });

    it("classifyAlterTable (via classifyAdditiveStatement): returns null (not confirmed additive) rather than crashing, when the ALTER TABLE clause list itself contains an unterminated dollar-quote tag", () => {
      const sql = `ALTER TABLE "T" ADD COLUMN "note" text DEFAULT $tag$unterminated`;
      expect(() => classifyAdditiveStatement(sql)).not.toThrow();
      expect(classifyAdditiveStatement(sql)).toBeNull();
    });

    it("classifyAlterTable: still classifies a well-formed ADD COLUMN clause (whose default value's dollar-quote DOES close) as additive", () => {
      const sql = `ALTER TABLE "T" ADD COLUMN "note" text DEFAULT $tag$closes fine$tag$`;
      expect(classifyAdditiveStatement(sql)).toBe("add optional column");
    });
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

  describe("coordinator drift exceptions (#1170)", () => {
    const nonAdditiveSql =
      'ALTER TABLE "Registration" ALTER COLUMN "clerkUserId" DROP NOT NULL';
    const migrationName = "20260807120000_registration_clerk_userid_nullable";
    const reason =
      "EventBrite-imported attendees never had a Clerk account; loader creates Registration rows with clerkUserId=NULL and links on first sign-in.";

    function exceptionFor(statement: string, overrides: Record<string, string> = {}) {
      return {
        migration: migrationName,
        statementHash: hashNormalizedStatement(statement),
        approvedBy: "Mark Hinkle",
        approvedAt: "2026-08-07",
        issue: "#1142",
        reason,
        ...overrides,
      };
    }

    it("rejects a non-additive statement with no matching exception", () => {
      const result = inspectSchemaDiff(nonAdditiveSql, { exceptions: [] });

      expect(result.safe).toBe(false);
      expect(result.rejected).toHaveLength(1);
      expect(result.approved).toEqual([]);
    });

    it("approves a non-additive statement when a matching exception is present", () => {
      const exceptions = [exceptionFor(nonAdditiveSql)];
      const result = inspectSchemaDiff(nonAdditiveSql, {
        exceptions,
        migration: migrationName,
      });

      expect(result.safe).toBe(true);
      expect(result.rejected).toEqual([]);
      expect(result.approved).toHaveLength(1);
      expect(result.approved[0].operation).toBe(
        `coordinator-exempted: ${reason}`
      );
      expect(summarizeApprovedOperations(result.approved)).toContain(
        "coordinator-exempted:"
      );
    });

    it("rejects when the exception hash no longer matches (SQL changed)", () => {
      const exceptions = [
        exceptionFor(nonAdditiveSql, {
          statementHash: hashNormalizedStatement(
            'ALTER TABLE "Registration" ALTER COLUMN "clerkUserId" SET NOT NULL'
          ),
        }),
      ];
      const result = inspectSchemaDiff(nonAdditiveSql, {
        exceptions,
        migration: migrationName,
      });

      expect(result.safe).toBe(false);
      expect(result.rejected).toHaveLength(1);
    });

    it("hash normalization matches functionally-identical whitespace variants", () => {
      const compact = nonAdditiveSql;
      const spaced = `
        ALTER TABLE  "Registration"
          ALTER   COLUMN  "clerkUserId"
          DROP   NOT   NULL
      `;

      expect(hashNormalizedStatement(compact)).toBe(
        hashNormalizedStatement(spaced)
      );
      expect(matchDriftException(spaced, [exceptionFor(compact)], migrationName))
        .not.toBeNull();

      const result = inspectSchemaDiff(spaced, {
        exceptions: [exceptionFor(compact)],
        migration: migrationName,
      });
      expect(result.safe).toBe(true);
      expect(result.approved[0].operation).toContain("coordinator-exempted:");
    });

    it("requires the migration name to match when one is provided", () => {
      const exceptions = [exceptionFor(nonAdditiveSql)];
      const wrongMigration = inspectSchemaDiff(nonAdditiveSql, {
        exceptions,
        migration: "some_other_migration",
      });
      expect(wrongMigration.safe).toBe(false);

      // Live migrate diff has no migration folder name — match by hash alone.
      const liveDiff = inspectSchemaDiff(nonAdditiveSql, { exceptions });
      expect(liveDiff.safe).toBe(true);
    });

    it("inspectCommittedMigrations recognizes an exempted non-additive statement for that migration", () => {
      const exceptions = [exceptionFor(nonAdditiveSql)];
      const files = new Map<string, string>([
        [
          `/migrations/${migrationName}/migration.sql`,
          `${nonAdditiveSql};`,
        ],
      ]);
      const mockFs = {
        readdirSync(dir: string) {
          if (dir !== "/migrations") return [];
          return [
            {
              name: migrationName,
              isDirectory: () => true,
            },
          ];
        },
        readFileSync(filePath: string) {
          const sql = files.get(filePath);
          if (sql === undefined) {
            throw new Error(`ENOENT: ${filePath}`);
          }
          return sql;
        },
        statSync() {
          return { isDirectory: () => true };
        },
      };

      const result = inspectCommittedMigrations("/migrations", mockFs, {
        exceptions,
      });

      expect(result.safe).toBe(true);
      expect(result.scanned).toEqual([migrationName]);
      expect(result.rejected).toEqual([]);
      expect(result.exempted).toHaveLength(1);
      expect(result.exempted[0].operation).toBe(
        `coordinator-exempted: ${reason}`
      );
    });

    it("does not exempt destructive SQL even when a hash entry is present", () => {
      const dropSql = 'DROP TABLE "Registration"';
      const exceptions = [exceptionFor(dropSql)];
      // Destructive gate (inspectMigrationSql / inspectCommittedMigrations)
      // has no exception path — #1170 only exempts non-additive non-destructive.
      const migrationResult = inspectMigrationSql(dropSql);
      expect(migrationResult.safe).toBe(false);
      expect(migrationResult.rejected[0].reason).toBe("DROP TABLE");

      const files = new Map<string, string>([
        [`/migrations/${migrationName}/migration.sql`, `${dropSql};`],
      ]);
      const mockFs = {
        readdirSync() {
          return [{ name: migrationName, isDirectory: () => true }];
        },
        readFileSync(filePath: string) {
          const sql = files.get(filePath);
          if (sql === undefined) throw new Error(`ENOENT: ${filePath}`);
          return sql;
        },
        statSync() {
          return { isDirectory: () => true };
        },
      };
      const committed = inspectCommittedMigrations("/migrations", mockFs, {
        exceptions,
      });
      expect(committed.safe).toBe(false);
      expect(committed.rejected[0].reason).toBe("DROP TABLE");
      expect(committed.exempted).toEqual([]);
    });
  });
});
