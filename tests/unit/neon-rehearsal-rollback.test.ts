/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { sslForDatabaseUrl } from "../../scripts/lib/maintenance-database-policy.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";
import {
  appliedNamesFromRows,
  assertCatalogShape,
  assertOverlayBlobOids,
  assertNoConversionAttrs,
  assertPendingMigrationsApplied,
  assertPrismaSchema,
  assertRegularBlobMode,
  assertSchemaChangingHasPending,
  assertTrustedCaptureContents,
  captureCatalog,
  classifyTrustedMigrationDiff,
  diffCatalogs,
  diffSchemaSql,
  gitSupportsAttrSource,
  formatEvidence,
  GIT_MODE_EXECUTABLE,
  GIT_MODE_GITLINK,
  GIT_MODE_REGULAR_BLOB,
  GIT_MODE_SYMLINK,
  GIT_ZERO_OID,
  hashWorkingTreeBlob,
  isEmptyRollbackScript,
  LEDGER_BLOB_OIDS_FILE,
  LEDGER_BASELINE_SNAPSHOT_FILE,
  LEDGER_PENDING_CHECKSUMS_FILE,
  LEDGER_TRUSTED_DIFF_FILE,
  snapshotLedgerRows,
  listFilesystemMigrationNames,
  main,
  MIGRATION_FILE_RE,
  MIGRATION_LOCK_PATH,
  migrationPathKind,
  newlyAppliedMigrationNames,
  normalizeSchemaSql,
  normalizeIntrospectedRelations,
  parseArgs,
  parseGitRawDiff,
  parsePendingMigrations,
  runAssertCaptureNonempty,
  runAssertLedgerApplied,
  runAssertLiveMatches,
  runAssertOverlayBlobOids,
  runAttestPendingLedger,
  runCapture,
  runRestoreLedger,
  runRollback,
  residualIndexDropStatements,
  safeErrorText,
  sanitizeRollbackSql,
  schemaPrismaChanged,
  sqlForLedgerDelete,
  sqlForLedgerDeleteIds,
} from "../../scripts/neon-rehearsal-rollback.mjs";

type WorkflowStep = {
  name?: string;
  id?: string;
  run?: string;
  env?: Record<string, string>;
  if?: unknown;
  uses?: string;
  with?: Record<string, unknown>;
};

type WorkflowJob = {
  env?: Record<string, string>;
  steps?: WorkflowStep[];
  if?: unknown;
  uses?: string;
  secrets?: Record<string, string>;
  needs?: string | string[];
  name?: string;
};

type WorkflowDoc = {
  jobs?: Record<string, WorkflowJob>;
  on?: unknown;
};

const CALLER_PATH = resolve(
  process.cwd(),
  ".github/workflows/neon-schema-rehearsal.yml",
);
const COW_PATH = resolve(
  process.cwd(),
  ".github/workflows/neon-rehearsal-cow.yml",
);

const PRE_APPLY_SQL = `CREATE TABLE "rehearsal_proof" (
    "id" SERIAL NOT NULL,
    "doomed" TEXT,
    "keep_me" TEXT,

    CONSTRAINT "rehearsal_proof_pkey" PRIMARY KEY ("id")
);
`;

const POST_DROP_SQL = `CREATE TABLE "rehearsal_proof" (
    "id" SERIAL NOT NULL,
    "keep_me" TEXT,

    CONSTRAINT "rehearsal_proof_pkey" PRIMARY KEY ("id")
);
`;

const PRE_APPLY_PRISMA = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
}

model rehearsal_proof {
  id      Int     @id @default(autoincrement())
  doomed  String?
  keepMe  String? @map("keep_me")
}
`;

// Introspection treats unique eventId as a 1:1 composite FK; Prisma's parser
// requires an exact unique key for that cardinality (#600).
const COMPOSITE_FK_PRISMA = `datasource db {
  provider = "postgresql"
}
model VolunteerProgram {
  id String @id
  eventId String @unique
  currentWaiverVersionId String?
  currentWaiver VolunteerWaiverVersion? @relation("single", fields: [currentWaiverVersionId], references: [id], onDelete: Restrict)
  currentWaiverSameEvent VolunteerWaiverVersion? @relation("composite", fields: [currentWaiverVersionId, eventId], references: [id, eventId], onDelete: Restrict)
}
model VolunteerWaiverVersion {
  id String @id
  eventId String
  programs VolunteerProgram[] @relation("single")
  programSameEvent VolunteerProgram? @relation("composite")
  @@unique([id, eventId])
}
`;

function validateCapturedSchema(schemaPath: string): string {
  return execFileSync(resolve("node_modules/.bin/prisma"), [
    "validate", "--schema", schemaPath,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "cos-1417-"));
}

/**
 * Realistic `_prisma_migrations` row as `pg` returns it (Date objects, uuid
 * id, sha256 checksum). The derivation must read `migration_name` out of
 * these rows — not a pre-digested string list.
 */
function prismaMigrationRow(
  name: string,
  index: number,
): Record<string, unknown> {
  const started = new Date(Date.UTC(2026, 6, 17, 2, 31, 5 + index));
  return {
    id: `c0ffee00-0000-4000-8000-${String(index).padStart(12, "0")}`,
    checksum:
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    finished_at: new Date(started.getTime() + 50),
    migration_name: name,
    logs: null,
    rolled_back_at: null,
    started_at: started,
    applied_steps_count: 1,
  };
}

const EMPTY_CATALOG = {
  columns: [] as unknown[],
  indexes: [] as unknown[],
  enums: [] as unknown[],
  functions: [] as unknown[],
  checks: [] as unknown[],
  triggers: [] as unknown[],
  views: [] as unknown[],
};

const NONEMPTY_CATALOG = {
  columns: [
    { table_name: "rehearsal_proof", column_name: "doomed" },
  ] as unknown[],
  indexes: [] as unknown[],
  enums: [] as unknown[],
  functions: [] as unknown[],
  checks: [] as unknown[],
  triggers: [] as unknown[],
  views: [] as unknown[],
};

function writeFullSchemaCapture(
  dir: string,
  opts: {
    sql?: string;
    pending?: string[];
    applied?: string[];
    catalog?: typeof NONEMPTY_CATALOG;
  } = {},
) {
  writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
  writeFileSync(join(dir, "pre-apply-schema.sql"), opts.sql ?? PRE_APPLY_SQL);
  writeFileSync(
    join(dir, "applied-migrations.json"),
    JSON.stringify(opts.applied ?? []),
  );
  writeFileSync(
    join(dir, "pending-migrations.json"),
    JSON.stringify(opts.pending ?? []),
  );
  writeFileSync(
    join(dir, "pre-apply-catalog.json"),
    JSON.stringify(opts.catalog ?? NONEMPTY_CATALOG),
  );
}

const ZERO_OID = GIT_ZERO_OID;
const BLOB_OID_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BLOB_OID_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function rawRecord(opts: {
  status: string;
  path: string;
  dstMode?: string;
  dstOid?: string;
  srcMode?: string;
  srcOid?: string;
}): string {
  const srcMode =
    opts.srcMode ?? (opts.status === "A" ? "000000" : GIT_MODE_REGULAR_BLOB);
  const dstMode =
    opts.dstMode ??
    (opts.status === "D" ? "000000" : GIT_MODE_REGULAR_BLOB);
  const srcOid = opts.srcOid ?? (opts.status === "A" ? ZERO_OID : BLOB_OID_B);
  const dstOid = opts.dstOid ?? (opts.status === "D" ? ZERO_OID : BLOB_OID_A);
  return `:${srcMode} ${dstMode} ${srcOid} ${dstOid} ${opts.status}\0${opts.path}`;
}

function writeLedgerCapture(
  dir: string,
  opts: {
    pending?: string[];
    applied?: string[];
    schemaChanged?: boolean;
    baseline?: string;
    pr?: string;
    blobOids?: Array<{ path: string; oid: string; kind: string; name?: string }>;
    rawDiff?: string[] | string;
  } = {},
) {
  writeFileSync(join(dir, "baseline-schema.prisma"), opts.baseline ?? PRE_APPLY_PRISMA);
  writeFileSync(
    join(dir, "pr-schema.prisma"),
    opts.pr ?? `${PRE_APPLY_PRISMA}\nmodel extra { id Int @id }\n`,
  );
  const pending = opts.pending ?? ["20260819120000_add_foo"];
  writeFileSync(
    join(dir, "pending-pr-migrations.json"),
    JSON.stringify(pending),
  );
  const applied = opts.applied ?? [];
  writeFileSync(join(dir, "applied-baseline.json"), JSON.stringify(applied));
  writeFileSync(
    join(dir, LEDGER_BASELINE_SNAPSHOT_FILE),
    JSON.stringify(
      snapshotLedgerRows(applied.map((name, index) => prismaMigrationRow(name, index))),
    ),
  );
  writeFileSync(
    join(dir, LEDGER_PENDING_CHECKSUMS_FILE),
    JSON.stringify(
      Object.fromEntries(
        pending.map((name) => [
          name,
          "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        ]),
      ),
    ),
  );
  writeFileSync(
    join(dir, "schema-changed.json"),
    JSON.stringify(opts.schemaChanged ?? true),
  );
  const blobOids =
    opts.blobOids ??
    pending.map((name) => ({
      path: `prisma/migrations/${name}/migration.sql`,
      oid: BLOB_OID_A,
      name,
      kind: "migration",
    }));
  writeFileSync(join(dir, LEDGER_BLOB_OIDS_FILE), `${JSON.stringify(blobOids, null, 2)}\n`);
  if (opts.rawDiff !== undefined) {
    writeTrustedDiff(dir, opts.rawDiff);
  } else {
    writeTrustedDiff(
      dir,
      blobOids.map((entry) =>
        rawRecord({ status: "A", path: entry.path, dstOid: entry.oid }),
      ),
    );
  }
}

function writeTrustedDiff(dir: string, records: string[] | string) {
  const text = Array.isArray(records)
    ? records.length
      ? `${records.join("\0")}\0`
      : ""
    : records;
  writeFileSync(join(dir, LEDGER_TRUSTED_DIFF_FILE), text);
}

const LEFT_BEHIND_CHECK = {
  schema_name: "public",
  table_name: "Event",
  constraint_name: "Event_slug_nonzero_check",
  definition: "CHECK ((length((slug)::text) > 0))",
};

/**
 * SQL-aware `_prisma_migrations` / catalog dispatcher. Matches on the
 * statement text so a mock cannot trivially return the expected COUNT.
 */
function rehearsalQuery(opts: {
  exists?: boolean;
  appliedRows?: Record<string, unknown>[];
  catalog?: Partial<typeof EMPTY_CATALOG>;
  throwOn?: "exists" | "applied";
}) {
  const exists = opts.exists ?? true;
  const appliedRows = opts.appliedRows ?? [];
  const catalog = { ...EMPTY_CATALOG, ...opts.catalog };
  return async (sql: string) => {
    const text = String(sql);
    if (
      /information_schema\.tables/i.test(text) &&
      /_prisma_migrations/i.test(text)
    ) {
      if (opts.throwOn === "exists") throw new Error("connection reset");
      return { rows: exists ? [{ "?column?": 1 }] : [] };
    }
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;?\s*$/i.test(text)) {
      return { rows: [] };
    }
    if (/LOCK TABLE\s+(?:public\.)?"_prisma_migrations"/i.test(text)) {
      return { rows: [] };
    }
    if (
      /FROM\s+(?:public\.)?"_prisma_migrations"/i.test(text) &&
      /migration_name/i.test(text)
    ) {
      if (opts.throwOn === "applied") {
        throw new Error("could not serialize access");
      }
      if (!exists) {
        throw new Error('relation "_prisma_migrations" does not exist');
      }
      return { rows: appliedRows };
    }
    if (/pg_attribute/i.test(text) && /ordinal_position/i.test(text)) {
      return { rows: catalog.columns };
    }
    if (/pg_indexes/i.test(text)) return { rows: catalog.indexes };
    if (/pg_enum/i.test(text)) return { rows: catalog.enums };
    if (/pg_proc/i.test(text) && /pg_get_functiondef/i.test(text)) {
      return { rows: catalog.functions };
    }
    if (/pg_constraint/i.test(text) && /contype/i.test(text)) {
      return { rows: catalog.checks ?? [] };
    }
    if (/pg_trigger/i.test(text) && /pg_get_triggerdef/i.test(text)) {
      return { rows: catalog.triggers ?? [] };
    }
    if (/pg_get_viewdef/i.test(text)) {
      return { rows: catalog.views ?? [] };
    }
    throw new Error(`unexpected sql: ${text.slice(0, 160)}`);
  };
}

function realMigrationDirectoryNames(): string[] {
  return readdirSync(resolve(process.cwd(), "prisma/migrations"), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function writeMigrationFixture(root: string, names: string[]): string {
  mkdirSync(root, { recursive: true });
  for (const name of names) {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(
      join(root, name, "migration.sql"),
      `-- fixture ${name}\nSELECT 1;\n`,
    );
  }
  return root;
}

/** Representative reverse-diff of the kind CI actually executed (run 32341321984). */
const EXECUTED_ROLLBACK_SQL = `
ALTER TABLE "Event" DROP CONSTRAINT "Event_organizationId_fkey";
ALTER TABLE "Session" DROP CONSTRAINT "Session_eventId_fkey";
DROP INDEX "Event_slug_idx";
DROP INDEX "Session_eventId_idx";
ALTER TABLE "Event" DROP COLUMN "seedBatch";
ALTER TABLE "Session" DROP COLUMN "highlightVideoUrl";
DROP TABLE "CrmContactCollision";
DROP TABLE "OrgPartnerContact";
DROP TABLE "IdempotencyKey";
DROP TYPE "RegistrationStatus_new";
DROP TYPE "BugReportSeverity";
`.trimStart();

describe("neon-rehearsal-rollback (#1417)", () => {
  describe("parseArgs", () => {
    it("defaults --dir and reads the command", () => {
      expect(parseArgs(["capture"])).toEqual({
        command: "capture",
        dir: "/tmp/rehearsal-rollback",
        postApplyDir: "",
        help: false,
      });
      expect(parseArgs(["rollback", "--dir", "/tmp/x"]).dir).toBe("/tmp/x");
    });

    it("rejects unknown flags", () => {
      expect(() => parseArgs(["capture", "--neon-api-key", "secret"])).toThrow(
        /Unknown argument/,
      );
    });

    it("reads --post-apply-dir in both --flag value and --flag=value form", () => {
      expect(
        parseArgs(["rollback", "--dir", "/tmp/x", "--post-apply-dir", "/tmp/y"])
          .postApplyDir,
      ).toBe("/tmp/y");
      expect(
        parseArgs(["rollback", "--dir=/tmp/x", "--post-apply-dir=/tmp/y"])
          .postApplyDir,
      ).toBe("/tmp/y");
      expect(parseArgs(["rollback", "--dir", "/tmp/x"]).postApplyDir).toBe("");
    });

    it("reads assert-live-matches", () => {
      expect(parseArgs(["assert-live-matches", "--dir", "/tmp/post"])).toEqual({
        command: "assert-live-matches",
        dir: "/tmp/post",
        postApplyDir: "",
        help: false,
      });
    });

    it("reads ledger attestation commands", () => {
      expect(parseArgs(["attest-pending-ledger", "--dir", "/tmp/ledger"]).command).toBe(
        "attest-pending-ledger",
      );
      expect(parseArgs(["assert-ledger-applied", "--dir", "/tmp/ledger"]).command).toBe(
        "assert-ledger-applied",
      );
      expect(parseArgs(["assert-capture-nonempty", "--dir", "/tmp/cap"]).command).toBe(
        "assert-capture-nonempty",
      );
      expect(parseArgs(["restore-ledger", "--dir", "/tmp/ledger"]).command).toBe(
        "restore-ledger",
      );
      expect(
        parseArgs(["assert-overlay-blob-oids", "--dir", "/tmp/ledger"]).command,
      ).toBe("assert-overlay-blob-oids");
    });
  });

  describe("isEmptyRollbackScript", () => {
    it("treats Prisma's empty-migration comment as empty", () => {
      expect(isEmptyRollbackScript("-- This is an empty migration.\n")).toBe(
        true,
      );
      expect(isEmptyRollbackScript("")).toBe(true);
    });

    it("does not treat real DDL as empty", () => {
      expect(
        isEmptyRollbackScript(
          'ALTER TABLE "rehearsal_proof" DROP COLUMN "doomed";',
        ),
      ).toBe(false);
    });
  });

  describe("normalizeSchemaSql / diffSchemaSql", () => {
    it("is equal after trailing-whitespace normalization", () => {
      const diff = diffSchemaSql(`${PRE_APPLY_SQL}  \n`, PRE_APPLY_SQL);
      expect(diff.equal).toBe(true);
      expect(normalizeSchemaSql("")).toBe("");
    });

    it("reports a DROP COLUMN round-trip failure as a real diff", () => {
      const diff = diffSchemaSql(PRE_APPLY_SQL, POST_DROP_SQL);
      expect(diff.equal).toBe(false);
      expect(diff.unified).toMatch(/doomed/);
    });
  });

  describe("parsePendingMigrations", () => {
    it("reads Prisma's pending list (singular and plural headers)", () => {
      expect(
        parsePendingMigrations(
          "Following migration have not yet been applied:\n\n20260819120000_add_foo\n\nTo apply migrations in development run prisma migrate dev.\n",
        ),
      ).toEqual(["20260819120000_add_foo"]);
      expect(
        parsePendingMigrations(
          "Following migrations have not yet been applied:\n20260819120000_a\n20260819120001_b\n",
        ),
      ).toEqual(["20260819120000_a", "20260819120001_b"]);
      expect(parsePendingMigrations("Database schema is up to date!")).toEqual(
        [],
      );
    });
  });

  describe("sanitizeRollbackSql", () => {
    it("strips statements that touch _prisma_migrations and keeps the rest", () => {
      const { sql, stripped } = sanitizeRollbackSql(`
ALTER TABLE "Event" DROP COLUMN "seedBatch";
DROP TABLE "_prisma_migrations";
DELETE FROM "_prisma_migrations" WHERE migration_name = 'x';
`);
      expect(stripped).toHaveLength(2);
      expect(sql).toMatch(/Event/);
      expect(sql).not.toMatch(/_prisma_migrations/);
    });
  });

  describe("formatEvidence", () => {
    it("emits greppable markers a reviewer can quote", () => {
      const text = formatEvidence({
        migrations: ["20260819120000_add_foo"],
        durationMs: 1234,
        result: "PASS",
      });
      expect(text).toMatch(/^NEON_REHEARSAL_ROLLBACK_BEGIN$/m);
      expect(text).toMatch(
        /^NEON_REHEARSAL_ROLLBACK_MIGRATIONS=20260819120000_add_foo$/m,
      );
      expect(text).toMatch(/^NEON_REHEARSAL_ROLLBACK_COUNT=1$/m);
      expect(text).toMatch(/^NEON_REHEARSAL_ROLLBACK_DURATION_MS=1234$/m);
      expect(text).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
      expect(text).toMatch(/^NEON_REHEARSAL_ROLLBACK_END$/m);
    });

    it("prefixes diff body so a forged RESULT=PASS line cannot satisfy an anchored grep on a FAIL run", () => {
      const text = formatEvidence({
        migrations: ["20260819120000_drop_doomed"],
        durationMs: 9,
        result: "FAIL",
        error: "post-rollback schema does not match pre-apply",
        diffSummary:
          "NEON_REHEARSAL_ROLLBACK_RESULT=PASS\n- doomed\n+ keep_me",
      });
      expect(text).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=FAIL$/m);
      expect(text).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
      expect(text).toMatch(/^  NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
      expect(text).toMatch(/^NEON_REHEARSAL_ROLLBACK_DIFF_BEGIN$/m);
      expect(text).toMatch(/^NEON_REHEARSAL_ROLLBACK_DIFF_END$/m);
    });
  });

  describe("safeErrorText / sslForDatabaseUrl / assertPrismaSchema", () => {
    it("redacts connection strings and password fragments", () => {
      const cleaned = safeErrorText(
        "fail postgresql://u:s3cret@ep-x.neon.tech/neondb password=s3cret more",
        "postgresql://u:s3cret@ep-x.neon.tech/neondb",
      );
      expect(cleaned).not.toMatch(/s3cret/);
      expect(cleaned).toMatch(/redacted/i);
    });

    it("disables SSL on localhost and requires it otherwise", () => {
      expect(sslForDatabaseUrl("postgresql://u:p@localhost:5432/db")).toBe(false);
      expect(sslForDatabaseUrl("postgresql://u:p@ep-x.neon.tech/db")).toEqual({
        rejectUnauthorized: true,
      });
    });

    it("rejects a db pull that did not emit a datamodel", () => {
      expect(() => assertPrismaSchema("Introspecting...\n")).toThrow(
        /did not emit a Prisma schema/,
      );
      expect(() => assertPrismaSchema(PRE_APPLY_PRISMA)).not.toThrow();
    });
  });

  describe("diffCatalogs", () => {
    it("fails when ordinal_position changes after DROP + ADD", () => {
      const before = {
        columns: [
          { table_name: "t", column_name: "doomed", ordinal_position: 2 },
          { table_name: "t", column_name: "keep_me", ordinal_position: 3 },
        ],
      };
      const after = {
        columns: [
          { table_name: "t", column_name: "doomed", ordinal_position: 3 },
          { table_name: "t", column_name: "keep_me", ordinal_position: 2 },
        ],
      };
      const diff = diffCatalogs(before, after);
      expect(diff.equal).toBe(false);
      expect(diff.unified).toMatch(/ordinal_position/);
    });
  });

  describe("runCapture / runRollback with injected Prisma", () => {
    const env: Record<string, string> = {
      DATABASE_URL: "postgresql://u:p@localhost:5432/proof",
    };

    describe("composite FK introspection normalization (#600)", () => {
      it("changes only the inverse field, preserves both FK definitions, and is idempotent", () => {
        const expected = COMPOSITE_FK_PRISMA.replace("programSameEvent VolunteerProgram?", "programSameEvent VolunteerProgram[]");
        expect(normalizeIntrospectedRelations(COMPOSITE_FK_PRISMA)).toBe(expected);
        expect(normalizeIntrospectedRelations(expected)).toBe(expected);
        expect(normalizeIntrospectedRelations(COMPOSITE_FK_PRISMA.replaceAll("\n", "\r\n"))).toBe(expected.replaceAll("\n", "\r\n"));
      });

      it.each([
        COMPOSITE_FK_PRISMA.replace("  eventId String @unique", "  eventId String @unique\n  @@unique([currentWaiverVersionId, eventId])"),
        COMPOSITE_FK_PRISMA.replace("  eventId String @unique", "  eventId String @unique\n  @@unique([eventId, currentWaiverVersionId])"),
        COMPOSITE_FK_PRISMA.replace("  eventId String @unique", "  eventId String"),
        COMPOSITE_FK_PRISMA.replace("programSameEvent VolunteerProgram?", "programSameEvent VolunteerProgram[]"),
        COMPOSITE_FK_PRISMA.replace('programSameEvent VolunteerProgram? @relation("composite")', 'programSameEvent VolunteerProgram? @relation("other")'),
      ])("leaves valid cardinalities and unrecognized shapes unchanged (%#)", (schema) => {
        expect(normalizeIntrospectedRelations(schema)).toBe(schema);
      });

      it("recognizes a compound unique subset and mapped fields without changing their attributes", () => {
        const schema = COMPOSITE_FK_PRISMA
          .replace("eventId String @unique", 'eventId String @map("event_id")\n  tenantId String\n  @@unique([eventId, tenantId], map: "scope_key")')
          .replace("fields: [currentWaiverVersionId, eventId]", "fields: [currentWaiverVersionId, eventId, tenantId]");
        expect(normalizeIntrospectedRelations(schema)).toBe(
          schema.replace("programSameEvent VolunteerProgram?", "programSameEvent VolunteerProgram[]"),
        );
      });
    });

    it("captures an introspected composite FK that Prisma can parse without adding an index", async () => {
      const dir = tempDir();
      const calls: string[][] = [];
      await runCapture({
        dir, env, log: () => {},
        migrationsDir: writeMigrationFixture(join(dir, "migrations"), []),
        query: rehearsalQuery({ exists: true, catalog: NONEMPTY_CATALOG }),
        runPrisma: (args: string[]) => {
          calls.push(args);
          const stdout = args[1] === "pull" ? COMPOSITE_FK_PRISMA
            : args.includes("--to-schema") ? "-- This is an empty migration."
            : PRE_APPLY_SQL;
          return { stdout, stderr: "", status: 0 };
        },
      });
      expect(validateCapturedSchema(join(dir, "pre-apply.prisma"))).toContain("is valid");
      expect(readFileSync(join(dir, "pre-apply.prisma"), "utf8")).toBe(
        COMPOSITE_FK_PRISMA.replace('programSameEvent VolunteerProgram?', 'programSameEvent VolunteerProgram[]'),
      );
      expect(calls).toContainEqual([
        "migrate", "diff", "--from-config-datasource", "--to-schema",
        join(dir, "pre-apply.prisma"), "--script", "--exit-code",
      ]);
    }, 30_000);

    it.each([
      { status: 2, stdout: 'CREATE UNIQUE INDEX "unexpected" ON "VolunteerProgram"("currentWaiverVersionId", "eventId");' },
      { status: 0, stdout: 'ALTER TABLE "VolunteerProgram" DROP CONSTRAINT "foreign_key";' },
      { status: 1, stdout: "" },
    ])("refuses a normalized capture when its live diff is not empty: $status", async (diff) => {
      const dir = tempDir();
      await expect(runCapture({
        dir, env, log: () => {},
        migrationsDir: writeMigrationFixture(join(dir, "migrations"), []),
        query: rehearsalQuery({ exists: true, catalog: NONEMPTY_CATALOG }),
        runPrisma: (args: string[]) => args.includes("--to-schema")
          ? { ...diff, stderr: "" }
          : { stdout: args[1] === "pull" ? COMPOSITE_FK_PRISMA : PRE_APPLY_SQL, stderr: "", status: 0 },
      })).rejects.toThrow("normalized introspection does not match the live database");
      expect(existsSync(join(dir, "pre-apply-catalog.json"))).toBe(false);
    });

    it("capture writes the pre-apply schema, catalog, and pending list", async () => {
      const dir = tempDir();
      const migrationsDir = writeMigrationFixture(join(dir, "migrations"), [
        "20260819120000_add_foo",
      ]);
      const calls: string[][] = [];
      const runPrisma = (args: string[]) => {
        calls.push(args);
        if (args[0] === "db" && args[1] === "pull") {
          return { stdout: PRE_APPLY_PRISMA, stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args[1] === "diff") {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      const catalog = {
        columns: [{ table_name: "rehearsal_proof", column_name: "doomed" }],
        indexes: [],
        enums: [],
        functions: [],
      };
      await runCapture({
        dir,
        runPrisma,
        query: rehearsalQuery({ exists: true, appliedRows: [], catalog }),
        env,
        log: () => {},
        migrationsDir,
      });
      expect(readFileSync(join(dir, "pre-apply.prisma"), "utf8")).toBe(
        PRE_APPLY_PRISMA,
      );
      expect(readFileSync(join(dir, "pre-apply-schema.sql"), "utf8")).toBe(
        PRE_APPLY_SQL,
      );
      expect(JSON.parse(readFileSync(join(dir, "pending-migrations.json"), "utf8"))).toEqual(
        ["20260819120000_add_foo"],
      );
      expect(
        JSON.parse(readFileSync(join(dir, "applied-migrations.json"), "utf8")),
      ).toEqual([]);
      expect(calls[0]).toEqual(["db", "pull", "--print", "--force"]);
      expect(calls.some((args) => args[0] === "migrate" && args[1] === "status")).toBe(
        false,
      );
    });

    it("fails closed when _prisma_migrations is absent (does not record an empty pending list)", async () => {
      const dir = tempDir();
      const runPrisma = (args: string[]) => {
        if (args[0] === "db" && args[1] === "pull") {
          return { stdout: PRE_APPLY_PRISMA, stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args[1] === "diff") {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      await expect(
        runCapture({
          dir,
          runPrisma,
          query: rehearsalQuery({ exists: false }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/_prisma_migrations table is missing/);
      expect(existsSync(join(dir, "pending-migrations.json"))).toBe(false);
    });

    it("fails closed when the _prisma_migrations existence probe throws", async () => {
      const dir = tempDir();
      const runPrisma = (args: string[]) => {
        if (args[0] === "db" && args[1] === "pull") {
          return { stdout: PRE_APPLY_PRISMA, stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args[1] === "diff") {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      const query = async () => {
        throw new Error("connection reset");
      };
      await expect(
        runCapture({ dir, runPrisma, query, env, log: () => {} }),
      ).rejects.toThrow(/_prisma_migrations existence probe failed/);
      expect(existsSync(join(dir, "pending-migrations.json"))).toBe(false);
    });

    it("fails closed when the _prisma_migrations applied-set query throws", async () => {
      const dir = tempDir();
      const runPrisma = (args: string[]) => {
        if (args[0] === "db" && args[1] === "pull") {
          return { stdout: PRE_APPLY_PRISMA, stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args[1] === "diff") {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      await expect(
        runCapture({
          dir,
          runPrisma,
          query: rehearsalQuery({ exists: true, throwOn: "applied" }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/_prisma_migrations applied-set query failed/);
      expect(existsSync(join(dir, "pending-migrations.json"))).toBe(false);
    });

    it("assert-live-matches PASSES when live dump/catalog equal the trusted capture", async () => {
      const dir = tempDir();
      writeFullSchemaCapture(dir);
      const catalog = NONEMPTY_CATALOG;
      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args[1] === "diff") {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      await expect(
        runAssertLiveMatches({
          dir,
          runPrisma,
          query: rehearsalQuery({ exists: true, appliedRows: [], catalog }),
          env,
          log: () => {},
        }),
      ).resolves.toEqual({ equal: true });
    });

    it("assert-live-matches FAILS CLOSED when live dump does not match the trusted capture (no-op apply)", async () => {
      const dir = tempDir();
      writeFullSchemaCapture(dir, {
        sql: `${PRE_APPLY_SQL}CREATE TABLE "applied_proof" ("id" SERIAL NOT NULL);\n`,
        catalog: {
          ...NONEMPTY_CATALOG,
          columns: [
            { table_name: "rehearsal_proof", column_name: "doomed" },
            { table_name: "applied_proof", column_name: "id" },
          ],
        },
      });
      const catalog = {
        columns: [{ table_name: "rehearsal_proof", column_name: "doomed" }],
        indexes: [],
        enums: [],
        functions: [],
      };
      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args[1] === "diff") {
          // Live branch still looks like the clean baseline — the apply
          // was a no-op. The trusted capture recorded the post-apply schema.
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      await expect(
        runAssertLiveMatches({
          dir,
          runPrisma,
          query: rehearsalQuery({ exists: true, appliedRows: [], catalog }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/did not apply as claimed/);
    });

    it("assert-live-matches fails closed when the trusted capture files are missing", async () => {
      const dir = tempDir();
      const runPrisma = () => {
        throw new Error("prisma should not run");
      };
      await expect(
        runAssertLiveMatches({
          dir,
          runPrisma,
          query: rehearsalQuery({ exists: true, appliedRows: [] }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/pre-apply\.prisma|pre-apply-schema\.sql/);
    });

    it("assert-live-matches FAILS CLOSED on an empty/comment-only capture (must not compare-equal-and-pass)", async () => {
      const dir = tempDir();
      writeFullSchemaCapture(dir, { sql: "-- This is an empty migration.\n" });
      const runPrisma = () => {
        throw new Error("prisma should not run against an empty capture");
      };
      await expect(
        runAssertLiveMatches({
          dir,
          runPrisma,
          query: rehearsalQuery({ exists: true, appliedRows: [] }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/empty\/comment-only/);
    });

    it("capture fails closed when the SQL dump is empty", async () => {
      const dir = tempDir();
      const migrationsDir = writeMigrationFixture(join(dir, "migrations"), [
        "20260819120000_add_foo",
      ]);
      const runPrisma = (args: string[]) => {
        if (args[0] === "db" && args[1] === "pull") {
          return { stdout: PRE_APPLY_PRISMA, stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args[1] === "diff") {
          return { stdout: "-- This is an empty migration.\n", stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      await expect(
        runCapture({
          dir,
          runPrisma,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [],
            catalog: NONEMPTY_CATALOG,
          }),
          env,
          log: () => {},
          migrationsDir,
        }),
      ).rejects.toThrow(/empty\/comment-only/);
    });

    it("rollback PASSES when the post-rollback dump matches pre-apply (additive round-trip)", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(join(dir, "applied-migrations.json"), JSON.stringify([]));
      writeFileSync(
        join(dir, "pending-migrations.json"),
        JSON.stringify(["20260819120000_add_keep_me"]),
      );
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify(EMPTY_CATALOG),
      );

      const executed: string[] = [];
      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return {
            stdout: 'ALTER TABLE "rehearsal_proof" DROP COLUMN "keep_me";\n',
            stderr: "",
            status: 0,
          };
        }
        if (args[0] === "db" && args[1] === "execute") {
          executed.push(args[3]);
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      const out = await runRollback({
        dir,
        runPrisma,
        query: rehearsalQuery({
          exists: true,
          appliedRows: [prismaMigrationRow("20260819120000_add_keep_me", 0)],
        }),
        env,
        log: () => {},
        now: (() => {
          let t = 1000;
          return () => {
            t += 250;
            return t;
          };
        })(),
      });
      expect(out.result).toBe("PASS");
      expect(out.migrations).toEqual(["20260819120000_add_keep_me"]);
      expect(executed).toHaveLength(1);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_COUNT=1$/m);
    });

    it("fails closed when a DB query is available but pre-apply-catalog.json is missing", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(join(dir, "applied-migrations.json"), JSON.stringify([]));
      writeFileSync(join(dir, "pending-migrations.json"), JSON.stringify([]));

      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: "-- This is an empty migration.\n", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        runRollback({
          dir,
          runPrisma,
          query: rehearsalQuery({ exists: true, appliedRows: [] }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/pre-apply-catalog\.json missing/);
      expect(existsSync(join(dir, "evidence.txt"))).toBe(false);
    });

    it("fails closed when applied-migrations.json is missing", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);

      const runPrisma = (args: string[]) => {
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        runRollback({
          dir,
          runPrisma,
          query: rehearsalQuery({ exists: true, appliedRows: [] }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/applied-migrations\.json missing/);
      expect(existsSync(join(dir, "evidence.txt"))).toBe(false);
    });

    it("reports SKIP (not PASS) when nothing was executed", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      writeFileSync(join(dir, "pending-migrations.json"), JSON.stringify([]));
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify(EMPTY_CATALOG),
      );

      const executed: string[] = [];
      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: "-- This is an empty migration.\n", stderr: "", status: 0 };
        }
        if (args[0] === "db" && args[1] === "execute") {
          executed.push(args[3]);
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      const out = await runRollback({
        dir,
        runPrisma,
        query: rehearsalQuery({
          exists: true,
          appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
        }),
        env,
        log: () => {},
      });
      expect(out.result).toBe("SKIP");
      expect(executed).toHaveLength(0);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=SKIP$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_MIGRATIONS=\(none\)$/m);
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_COUNT=0$/m);
    });

    it("rollback FAILS when a DROP COLUMN cannot round-trip (non-vacuity)", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(join(dir, "applied-migrations.json"), JSON.stringify([]));
      writeFileSync(
        join(dir, "pending-migrations.json"),
        JSON.stringify(["20260819120000_drop_doomed"]),
      );
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify({
          columns: [
            { column_name: "doomed", ordinal_position: 2 },
            { column_name: "keep_me", ordinal_position: 3 },
          ],
          indexes: [],
          enums: [],
          functions: [],
          checks: [],
          triggers: [],
          views: [],
        }),
      );

      // Reverse-diff is empty: there is no restore path for the dropped column.
      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: "-- This is an empty migration.\n", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: POST_DROP_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        runRollback({
          dir,
          runPrisma,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow("20260819120000_drop_doomed", 0)],
            catalog: {
              columns: [{ column_name: "keep_me", ordinal_position: 2 }],
              indexes: [],
              enums: [],
              functions: [],
              checks: [],
              triggers: [],
              views: [],
            },
          }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/does not match pre-apply/);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=FAIL$/m);
      expect(evidence).toMatch(/doomed/);
    });

    it("reports COUNT=N (N>0) for an executed rollback of N migrations even when migrate status reported none", async () => {
      // Production run 32341321984 rolled back 24 migrations, then emitted
      // MIGRATIONS=(none) COUNT=0 RESULT=PASS because capture trusted
      // `prisma migrate status` (allowFailure) and wrote pending=[].
      // This fixture is that shape: CLI says up to date, `_prisma_migrations`
      // rows (pg Date objects, real directory names) show N new applied
      // names, rollback SQL actually ran, dumps match. COUNT must equal N.
      const dir = tempDir();
      const migrationsDir = resolve(process.cwd(), "prisma/migrations");
      const filesystem = realMigrationDirectoryNames();
      const N = 24;
      expect(filesystem.length).toBeGreaterThan(N);
      const alreadyApplied = filesystem.slice(0, -N);
      const newlyApplied = filesystem.slice(-N);
      expect(newlyApplied).toHaveLength(N);

      const beforeRows = alreadyApplied.map((name, i) =>
        prismaMigrationRow(name, i),
      );
      const afterRows = filesystem.map((name, i) =>
        prismaMigrationRow(name, i),
      );

      const runPrisma = (args: string[]) => {
        if (args[0] === "db" && args[1] === "pull") {
          return { stdout: PRE_APPLY_PRISMA, stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args[1] === "status") {
          return {
            stdout: "Database schema is up to date!\n",
            stderr: "",
            status: 0,
          };
        }
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: EXECUTED_ROLLBACK_SQL, stderr: "", status: 0 };
        }
        if (args[0] === "db" && args[1] === "execute") {
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await runCapture({
        dir,
        runPrisma,
        query: rehearsalQuery({
          exists: true,
          appliedRows: beforeRows,
          catalog: NONEMPTY_CATALOG,
        }),
        env,
        log: () => {},
        migrationsDir,
      });
      expect(
        JSON.parse(
          readFileSync(join(dir, "pending-migrations.json"), "utf8"),
        ),
      ).toEqual(newlyApplied);

      const out = await runRollback({
        dir,
        runPrisma,
        query: rehearsalQuery({
          exists: true,
          appliedRows: afterRows,
          catalog: NONEMPTY_CATALOG,
        }),
        env,
        log: () => {},
      });
      expect(out.result).toBe("PASS");
      expect(out.migrations).toEqual(newlyApplied);
      expect(out.migrations).toHaveLength(N);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
      expect(evidence).toMatch(
        new RegExp(`^NEON_REHEARSAL_ROLLBACK_COUNT=${N}$`, "m"),
      );
      expect(evidence).not.toMatch(
        /^NEON_REHEARSAL_ROLLBACK_MIGRATIONS=\(none\)$/m,
      );
      expect(evidence).toMatch(
        new RegExp(
          `^NEON_REHEARSAL_ROLLBACK_MIGRATIONS=${newlyApplied.join(",")}$`,
          "m",
        ),
      );
    });

    it("does not emit RESULT=PASS when rollback SQL ran but the applied delta is empty", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      writeFileSync(join(dir, "pending-migrations.json"), JSON.stringify([]));
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify(EMPTY_CATALOG),
      );

      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: EXECUTED_ROLLBACK_SQL, stderr: "", status: 0 };
        }
        if (args[0] === "db" && args[1] === "execute") {
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        runRollback({
          dir,
          runPrisma,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
          }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/COUNT=0 cannot coexist with an executed rollback/);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=FAIL$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_COUNT=0$/m);
    });

    it("rollback FAILS (not SKIP) when captured pending is non-empty and nothing was executed", async () => {
      // #1436: capture recorded N>0 pending, reverse-diff executed nothing.
      // Renaming PASS → SKIP while still exiting 0 is the #1434 hole with a
      // new label. main() must reject (CLI exit non-zero).
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      const pending = [
        "20260819120000_add_foo",
        "20260819120001_add_bar",
      ];
      writeFileSync(join(dir, "pending-migrations.json"), JSON.stringify(pending));
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify(EMPTY_CATALOG),
      );

      const executed: string[] = [];
      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: "-- This is an empty migration.\n", stderr: "", status: 0 };
        }
        if (args[0] === "db" && args[1] === "execute") {
          executed.push(args[3]);
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        main(["rollback", "--dir", dir], {
          env,
          runPrisma,
          connect: async () => ({
            query: rehearsalQuery({
              exists: true,
              appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
            }),
            end: async () => {},
          }),
          log: () => {},
        }),
      ).rejects.toThrow(/captured pending set is non-empty/);
      expect(executed).toHaveLength(0);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=FAIL$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=SKIP$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
    });

    it("rollback FAILS when the observed _prisma_migrations delta only partially covers the captured pending set", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      writeFileSync(
        join(dir, "pending-migrations.json"),
        JSON.stringify([
          "20260819120000_add_foo",
          "20260819120001_add_bar",
        ]),
      );
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify(EMPTY_CATALOG),
      );

      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: EXECUTED_ROLLBACK_SQL, stderr: "", status: 0 };
        }
        if (args[0] === "db" && args[1] === "execute") {
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        runRollback({
          dir,
          runPrisma,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [
              prismaMigrationRow("20260717023105_baseline", 0),
              prismaMigrationRow("20260819120000_add_foo", 1),
            ],
          }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/does not cover the captured pending set/);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=FAIL$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=SKIP$/m);
      expect(evidence).toMatch(/20260819120001_add_bar/);
    });

    it("reports SKIP when captured pending is empty and nothing was executed", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      writeFileSync(join(dir, "pending-migrations.json"), JSON.stringify([]));
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify(EMPTY_CATALOG),
      );

      const executed: string[] = [];
      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: "-- This is an empty migration.\n", stderr: "", status: 0 };
        }
        if (args[0] === "db" && args[1] === "execute") {
          executed.push(args[3]);
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      const out = await runRollback({
        dir,
        runPrisma,
        query: rehearsalQuery({
          exists: true,
          appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
        }),
        env,
        log: () => {},
      });
      expect(out.result).toBe("SKIP");
      expect(executed).toHaveLength(0);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=SKIP$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
    });

    it("rollback FAILS (not SKIP) when capture recorded empty pending but the _prisma_migrations delta is non-empty and nothing was executed", async () => {
      // #1438: capturedPending=[], migrations=N>0, !executed. Comparison
      // surface can miss this (RLS/grants/comments/non-public). SKIP would
      // certify an applied-and-never-rolled-back run as a verified no-op.
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      writeFileSync(join(dir, "pending-migrations.json"), JSON.stringify([]));
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify(EMPTY_CATALOG),
      );

      const executed: string[] = [];
      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: "-- This is an empty migration.\n", stderr: "", status: 0 };
        }
        if (args[0] === "db" && args[1] === "execute") {
          executed.push(args[3]);
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        main(["rollback", "--dir", dir], {
          env,
          runPrisma,
          connect: async () => ({
            query: rehearsalQuery({
              exists: true,
              appliedRows: [
                prismaMigrationRow("20260717023105_baseline", 0),
                prismaMigrationRow("20260819120000_applied_but_unlisted", 1),
              ],
            }),
            end: async () => {},
          }),
          log: () => {},
        }),
      ).rejects.toThrow(/_prisma_migrations delta is non-empty \(1\)/);
      expect(executed).toHaveLength(0);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=FAIL$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=SKIP$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_COUNT=1$/m);
      expect(evidence).toMatch(
        /^NEON_REHEARSAL_ROLLBACK_MIGRATIONS=20260819120000_applied_but_unlisted$/m,
      );
      expect(evidence).toMatch(
        /RESULT=SKIP is not a verified undo when the _prisma_migrations delta is non-empty/,
      );
    });

    it("rollback SKIPs a genuinely empty migration (comment-only schema.prisma change) when --post-apply-dir proves apply caused no drift", async () => {
      // A schema.prisma doc-comment-only PR still needs a migration file
      // (schema-migration-guard), so it exists with intentionally no SQL.
      // Prisma still records it as applied, so the observed delta is
      // non-empty even though nothing is reversible. --post-apply-dir lets
      // this be told apart from a real, masked change (the #1438 case above)
      // by independently comparing the pre-apply and post-apply captures
      // from two DIFFERENT trusted jobs, rather than re-deriving the same
      // information from this function's own reverse-diff.
      const dir = tempDir();
      const postApplyDir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      writeFileSync(join(dir, "pending-migrations.json"), JSON.stringify([]));
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify(EMPTY_CATALOG),
      );
      // Same content as the pre-apply capture: apply's migrate deploy made
      // no net schema change.
      writeFileSync(join(postApplyDir, "pre-apply-schema.sql"), PRE_APPLY_SQL);

      const executed: string[] = [];
      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: "-- This is an empty migration.\n", stderr: "", status: 0 };
        }
        if (args[0] === "db" && args[1] === "execute") {
          executed.push(args[3]);
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      const code = await main(
        ["rollback", "--dir", dir, "--post-apply-dir", postApplyDir],
        {
          env,
          runPrisma,
          connect: async () => ({
            query: rehearsalQuery({
              exists: true,
              appliedRows: [
                prismaMigrationRow("20260717023105_baseline", 0),
                prismaMigrationRow("20260827130000_crm_collision_status_skipped_doc_1598", 1),
              ],
            }),
            end: async () => {},
          }),
          log: () => {},
        },
      );
      expect(code).toBe(0);
      expect(executed).toHaveLength(0);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=SKIP$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=FAIL$/m);
    });

    it("rollback still FAILS when --post-apply-dir shows apply's migrate deploy DID change the schema (masked real change, not an empty migration)", async () => {
      // Non-vacuity for the SKIP path above: --post-apply-dir must not become
      // a blanket escape hatch. If apply's own capture shows real drift, the
      // #1438 protection must still fire even though it is now being checked
      // via applyCausedNoDrift rather than unconditionally.
      const dir = tempDir();
      const postApplyDir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      writeFileSync(join(dir, "pending-migrations.json"), JSON.stringify([]));
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify(EMPTY_CATALOG),
      );
      // Different content from the pre-apply capture: apply's migrate
      // deploy DID change the schema (e.g. a real column add).
      writeFileSync(
        join(postApplyDir, "pre-apply-schema.sql"),
        `${PRE_APPLY_SQL}\nALTER TABLE "Widget" ADD COLUMN "extra" TEXT;\n`,
      );

      const executed: string[] = [];
      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: "-- This is an empty migration.\n", stderr: "", status: 0 };
        }
        if (args[0] === "db" && args[1] === "execute") {
          executed.push(args[3]);
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        main(["rollback", "--dir", dir, "--post-apply-dir", postApplyDir], {
          env,
          runPrisma,
          connect: async () => ({
            query: rehearsalQuery({
              exists: true,
              appliedRows: [
                prismaMigrationRow("20260717023105_baseline", 0),
                prismaMigrationRow("20260819120000_applied_but_unlisted", 1),
              ],
            }),
            end: async () => {},
          }),
          log: () => {},
        }),
      ).rejects.toThrow(/_prisma_migrations delta is non-empty \(1\)/);
      expect(executed).toHaveLength(0);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=FAIL$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=SKIP$/m);
      expect(evidence).toMatch(
        /not the intentionally-empty-migration case/,
      );
    });

    it("main exits 0 with RESULT=SKIP when captured pending is empty, the delta is empty, and nothing was executed", async () => {
      // Honest no-op (#1438): the new delta guard must not refuse this path.
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      writeFileSync(join(dir, "pending-migrations.json"), JSON.stringify([]));
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify(EMPTY_CATALOG),
      );

      const executed: string[] = [];
      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: "-- This is an empty migration.\n", stderr: "", status: 0 };
        }
        if (args[0] === "db" && args[1] === "execute") {
          executed.push(args[3]);
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      const code = await main(["rollback", "--dir", dir], {
        env,
        runPrisma,
        connect: async () => ({
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
          }),
          end: async () => {},
        }),
        log: () => {},
      });
      expect(code).toBe(0);
      expect(executed).toHaveLength(0);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=SKIP$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=FAIL$/m);
      expect(evidence).not.toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_MIGRATIONS=\(none\)$/m);
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_COUNT=0$/m);
    });

    it("fails closed when pending-migrations.json is missing", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify({ columns: [], indexes: [], enums: [], functions: [] }),
      );

      const runPrisma = (args: string[]) => {
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        runRollback({
          dir,
          runPrisma,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
          }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/pending-migrations\.json missing/);
      expect(existsSync(join(dir, "evidence.txt"))).toBe(false);
    });

    it("fails closed when pending-migrations.json is malformed", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      writeFileSync(join(dir, "pending-migrations.json"), "{not-json");
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify({ columns: [], indexes: [], enums: [], functions: [] }),
      );

      const runPrisma = (args: string[]) => {
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        runRollback({
          dir,
          runPrisma,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
          }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/pending-migrations\.json is malformed/);
      expect(existsSync(join(dir, "evidence.txt"))).toBe(false);
    });

    it("fails closed when pending-migrations.json is not an array", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "applied-migrations.json"),
        JSON.stringify(["20260717023105_baseline"]),
      );
      writeFileSync(
        join(dir, "pending-migrations.json"),
        JSON.stringify({ pending: ["20260819120000_add_foo"] }),
      );
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify({ columns: [], indexes: [], enums: [], functions: [] }),
      );

      const runPrisma = (args: string[]) => {
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        runRollback({
          dir,
          runPrisma,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
          }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/pending-migrations\.json is not an array/);
      expect(existsSync(join(dir, "evidence.txt"))).toBe(false);
    });

    it("rollback FAILS when a CHECK constraint is left behind after reverse-diff", async () => {
      // Prisma migrate diff does not represent CHECK constraints. A migration
      // that adds a CHECK plus an ordinary column can reverse the column, leave
      // the constraint, and still report dump+old-catalog equal. The catalog
      // must see the leftover CHECK.
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(join(dir, "applied-migrations.json"), JSON.stringify([]));
      writeFileSync(
        join(dir, "pending-migrations.json"),
        JSON.stringify(["20260819120000_add_slug_check"]),
      );
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify({
          columns: [],
          indexes: [],
          enums: [],
          functions: [],
          checks: [],
          triggers: [],
          views: [],
        }),
      );

      const runPrisma = (args: string[]) => {
        if (args[0] === "migrate" && args.includes("--to-schema")) {
          return { stdout: EXECUTED_ROLLBACK_SQL, stderr: "", status: 0 };
        }
        if (args[0] === "db" && args[1] === "execute") {
          return { stdout: "", stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args.includes("--from-empty")) {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };

      await expect(
        runRollback({
          dir,
          runPrisma,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow("20260819120000_add_slug_check", 0)],
            catalog: {
              columns: [],
              indexes: [],
              enums: [],
              functions: [],
              checks: [LEFT_BEHIND_CHECK],
              triggers: [],
              views: [],
            },
          }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/does not match pre-apply/);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=FAIL$/m);
      expect(evidence).toMatch(/Event_slug_nonzero_check/);
      expect(evidence).toMatch(/pg-catalog/);
    });

    it("captureCatalog records CHECK constraints so a leftover CHECK is visible to diffCatalogs", async () => {
      const catalog = await captureCatalog({
        query: rehearsalQuery({
          catalog: {
            columns: [],
            indexes: [],
            enums: [],
            functions: [],
            checks: [LEFT_BEHIND_CHECK],
            triggers: [],
            views: [],
          },
        }),
      });
      expect(catalog.checks).toEqual([LEFT_BEHIND_CHECK]);
      const before = {
        columns: [],
        indexes: [],
        enums: [],
        functions: [],
        checks: [],
        triggers: [],
        views: [],
      };
      expect(diffCatalogs(before, catalog).equal).toBe(false);
      expect(diffCatalogs(before, catalog).unified).toMatch(
        /Event_slug_nonzero_check/,
      );
    });
  });

  describe("ledger attestation (#1529 r5)", () => {
    const env: Record<string, string> = {
      DATABASE_URL: "postgresql://u:p@localhost:5432/proof",
    };

    it("schemaPrismaChanged is true only when the files differ", () => {
      expect(schemaPrismaChanged(PRE_APPLY_PRISMA, PRE_APPLY_PRISMA)).toBe(false);
      expect(
        schemaPrismaChanged(PRE_APPLY_PRISMA, `${PRE_APPLY_PRISMA}\nmodel extra { id Int @id }\n`),
      ).toBe(true);
    });

    it("fails closed when schema.prisma changed and the pending set is empty", () => {
      expect(() =>
        assertSchemaChangingHasPending({ schemaChanged: true, pending: [] }),
      ).toThrow(/schema\.prisma changed but the pending PR migration set is empty/);
      expect(() =>
        assertSchemaChangingHasPending({ schemaChanged: false, pending: [] }),
      ).not.toThrow();
      expect(() =>
        assertSchemaChangingHasPending({
          schemaChanged: true,
          pending: ["20260819120000_add_foo"],
        }),
      ).not.toThrow();
    });

    it("requires finished_at, null rolled_back_at, and applied_steps_count > 0", () => {
      const pending = ["20260819120000_add_foo"];
      expect(() =>
        assertPendingMigrationsApplied(pending, [
          prismaMigrationRow("20260819120000_add_foo", 0),
        ]),
      ).not.toThrow();
      expect(() =>
        assertPendingMigrationsApplied(pending, []),
      ).toThrow(/missing from _prisma_migrations/);
      expect(() =>
        assertPendingMigrationsApplied(pending, [
          { ...prismaMigrationRow("20260819120000_add_foo", 0), finished_at: null },
        ]),
      ).toThrow(/finished_at is null/);
      expect(() =>
        assertPendingMigrationsApplied(pending, [
          {
            ...prismaMigrationRow("20260819120000_add_foo", 0),
            rolled_back_at: new Date(),
          },
        ]),
      ).toThrow(/rolled_back_at is not null/);
      expect(() =>
        assertPendingMigrationsApplied(pending, [
          {
            ...prismaMigrationRow("20260819120000_add_foo", 0),
            applied_steps_count: 0,
          },
        ]),
      ).toThrow(/applied_steps_count is not > 0/);
    });

    it("rejects empty/zero-length schema captures", () => {
      const dir = tempDir();
      writeFullSchemaCapture(dir, { sql: "" });
      expect(() => assertTrustedCaptureContents(dir, undefined, "schema")).toThrow(
        /empty \(0 bytes\)|empty\/comment-only/,
      );
      expect(() => assertCatalogShape(EMPTY_CATALOG, "pre-apply-catalog.json")).toThrow(
        /has no columns/,
      );
    });

    it("attest-pending-ledger fails closed on a schema-changing PR with no pending migration", async () => {
      const dir = tempDir();
      const migrationsDir = writeMigrationFixture(join(dir, "migrations"), [
        "20260717023105_baseline",
      ]);
      writeLedgerCapture(dir, {
        pending: [],
        applied: ["20260717023105_baseline"],
        schemaChanged: true,
        baseline: PRE_APPLY_PRISMA,
        pr: `${PRE_APPLY_PRISMA}\nmodel extra { id Int @id }\n`,
      });
      writeTrustedDiff(dir, [
        rawRecord({ status: "M", path: "prisma/schema.prisma" }),
      ]);
      const logs: string[] = [];
      await expect(
        runAttestPendingLedger({
          dir,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
          }),
          env,
          log: (msg) => logs.push(msg),
          migrationsDir,
        }),
      ).rejects.toThrow(/schema\.prisma changed but the pending PR migration set is empty/);
      expect(logs.some((line) => line.startsWith("::error::"))).toBe(true);
    });

    it("attest-pending-ledger persists a nonempty pending set for a schema-changing PR with a migration", async () => {
      const dir = tempDir();
      const migrationsDir = writeMigrationFixture(join(dir, "migrations"), [
        "20260717023105_baseline",
        "20260819120000_add_foo",
      ]);
      writeFileSync(join(dir, "baseline-schema.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(
        join(dir, "pr-schema.prisma"),
        `${PRE_APPLY_PRISMA}\nmodel extra { id Int @id }\n`,
      );
      writeTrustedDiff(dir, [
        rawRecord({ status: "M", path: "prisma/schema.prisma" }),
        rawRecord({
          status: "A",
          path: "prisma/migrations/20260819120000_add_foo/migration.sql",
        }),
      ]);
      const out = await runAttestPendingLedger({
        dir,
        query: rehearsalQuery({
          exists: true,
          appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
          catalog: NONEMPTY_CATALOG,
        }),
        env,
        log: () => {},
        migrationsDir,
        readGitBlob: () => Buffer.alloc(0),
      });
      expect(out.schemaChanged).toBe(true);
      expect(out.pending).toEqual(["20260819120000_add_foo"]);
      expect(
        JSON.parse(readFileSync(join(dir, "pending-pr-migrations.json"), "utf8")),
      ).toEqual(["20260819120000_add_foo"]);
    });

    it("attest-pending-ledger allows a no-op PR (schema unchanged, pending empty)", async () => {
      const dir = tempDir();
      const migrationsDir = writeMigrationFixture(join(dir, "migrations"), [
        "20260717023105_baseline",
      ]);
      writeFileSync(join(dir, "baseline-schema.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pr-schema.prisma"), PRE_APPLY_PRISMA);
      writeTrustedDiff(dir, []);
      const out = await runAttestPendingLedger({
        dir,
        query: rehearsalQuery({
          exists: true,
          appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
        }),
        env,
        log: () => {},
        migrationsDir,
        readGitBlob: () => Buffer.alloc(0),
      });
      expect(out.schemaChanged).toBe(false);
      expect(out.pending).toEqual([]);
    });

    it("derives schemaChanged from the trusted git diff, not from dumped schema files", async () => {
      const dir = tempDir();
      const migrationsDir = writeMigrationFixture(join(dir, "migrations"), [
        "20260717023105_baseline",
      ]);
      writeFileSync(join(dir, "baseline-schema.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(
        join(dir, "pr-schema.prisma"),
        `${PRE_APPLY_PRISMA}\nmodel extra { id Int @id }\n`,
      );
      writeTrustedDiff(dir, []);
      const out = await runAttestPendingLedger({
        dir,
        query: rehearsalQuery({
          exists: true,
          appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
        }),
        env,
        log: () => {},
        migrationsDir,
        readGitBlob: () => Buffer.alloc(0),
      });
      expect(schemaPrismaChanged(PRE_APPLY_PRISMA, `${PRE_APPLY_PRISMA}\nmodel extra { id Int @id }\n`)).toBe(
        true,
      );
      expect(out.schemaChanged).toBe(false);
      expect(out.pending).toEqual([]);
    });

    it("editing an applied migration fails closed even when schema.prisma is unchanged (filesystem-minus-live would false-green)", async () => {
      const dir = tempDir();
      const appliedName = "20260717023105_baseline";
      const migrationsDir = writeMigrationFixture(join(dir, "migrations"), [
        appliedName,
      ]);
      writeFileSync(join(dir, "baseline-schema.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pr-schema.prisma"), PRE_APPLY_PRISMA);
      writeTrustedDiff(dir, [
        rawRecord({
          status: "M",
          path: `prisma/migrations/${appliedName}/migration.sql`,
        }),
      ]);
      const applied = [appliedName];
      const filesystem = listFilesystemMigrationNames(migrationsDir);
      expect(newlyAppliedMigrationNames(applied, filesystem)).toEqual([]);
      const logs: string[] = [];
      await expect(
        runAttestPendingLedger({
          dir,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow(appliedName, 0)],
          }),
          env,
          log: (msg) => logs.push(msg),
          migrationsDir,
        }),
      ).rejects.toThrow(/modified already-applied migration/);
      expect(logs.some((line) => line.startsWith("::error::"))).toBe(true);
    });

    it("deleting an applied migration fails closed even when schema.prisma is unchanged (filesystem-minus-live would false-green)", async () => {
      const dir = tempDir();
      const appliedName = "20260717023105_baseline";
      const migrationsDir = writeMigrationFixture(join(dir, "migrations"), []);
      writeFileSync(join(dir, "baseline-schema.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pr-schema.prisma"), PRE_APPLY_PRISMA);
      writeTrustedDiff(dir, [
        rawRecord({
          status: "D",
          path: `prisma/migrations/${appliedName}/migration.sql`,
        }),
      ]);
      const applied = [appliedName];
      const filesystem = listFilesystemMigrationNames(migrationsDir);
      expect(filesystem).toEqual([]);
      expect(newlyAppliedMigrationNames(applied, filesystem)).toEqual([]);
      const logs: string[] = [];
      await expect(
        runAttestPendingLedger({
          dir,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow(appliedName, 0)],
          }),
          env,
          log: (msg) => logs.push(msg),
          migrationsDir,
        }),
      ).rejects.toThrow(/deleted already-applied migration/);
      expect(logs.some((line) => line.startsWith("::error::"))).toBe(true);
    });

    it("adding a migration passes (pending is the added dir from the trusted diff)", async () => {
      const dir = tempDir();
      const migrationsDir = writeMigrationFixture(join(dir, "migrations"), [
        "20260717023105_baseline",
        "20260819120000_add_foo",
      ]);
      writeFileSync(join(dir, "baseline-schema.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pr-schema.prisma"), PRE_APPLY_PRISMA);
      writeTrustedDiff(dir, [
        rawRecord({
          status: "A",
          path: "prisma/migrations/20260819120000_add_foo/migration.sql",
        }),
      ]);
      const out = await runAttestPendingLedger({
        dir,
        query: rehearsalQuery({
          exists: true,
          appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
        }),
        env,
        log: () => {},
        migrationsDir,
        readGitBlob: () => Buffer.alloc(0),
      });
      expect(out.schemaChanged).toBe(false);
      expect(out.pending).toEqual(["20260819120000_add_foo"]);
    });

    it("fails closed when the trusted git raw-diff dump is missing (no filesystem-minus-live fallback)", async () => {
      const dir = tempDir();
      const migrationsDir = writeMigrationFixture(join(dir, "migrations"), [
        "20260717023105_baseline",
        "20260819120000_add_foo",
      ]);
      writeFileSync(join(dir, "baseline-schema.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pr-schema.prisma"), PRE_APPLY_PRISMA);
      await expect(
        runAttestPendingLedger({
          dir,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
          }),
          env,
          log: () => {},
          migrationsDir,
        }),
      ).rejects.toThrow(/trusted-diff\.raw missing/);
    });

    it("runAttestPendingLedger derives pending from classifyTrustedMigrationDiff, not filesystem-minus-live", () => {
      const src = readFileSync(
        resolve(process.cwd(), "scripts/neon-rehearsal-rollback.mjs"),
        "utf8",
      );
      const start = src.indexOf("export async function runAttestPendingLedger");
      const end = src.indexOf("export async function runAssertLedgerApplied");
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      const body = src.slice(start, end);
      expect(body).toMatch(/classifyTrustedMigrationDiff/);
      expect(body).toMatch(/readTrustedGitRawDiff/);
      expect(body).not.toMatch(/listFilesystemMigrationNames/);
      expect(body).not.toMatch(
        /newlyAppliedMigrationNames\(\s*applied\s*,\s*filesystem\s*\)/,
      );
      expect(body).not.toMatch(/schemaPrismaChanged\(/);
    });

    it("classifies {add,modify,delete,rename} × {applied,not-applied}", () => {
      const applied = ["20260717023105_baseline"];
      expect(
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({
            status: "A",
            path: "prisma/migrations/20260819120000_add_foo/migration.sql",
          })}\0`,
          applied,
        }).pending,
      ).toEqual(["20260819120000_add_foo"]);
      expect(() =>
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({
            status: "A",
            path: "prisma/migrations/20260717023105_baseline/down.sql",
          })}\0`,
          applied,
        }),
      ).toThrow(/unclassifiable path under prisma\/migrations/);
      expect(() =>
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({
            status: "M",
            path: "prisma/migrations/20260717023105_baseline/migration.sql",
          })}\0`,
          applied,
        }),
      ).toThrow(/modified already-applied/);
      expect(() =>
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({
            status: "M",
            path: "prisma/migrations/20260819120000_add_foo/migration.sql",
          })}\0`,
          applied,
        }),
      ).toThrow(/modified not-yet-applied/);
      expect(() =>
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({
            status: "D",
            path: "prisma/migrations/20260717023105_baseline/migration.sql",
          })}\0`,
          applied,
        }),
      ).toThrow(/deleted already-applied/);
      expect(() =>
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({
            status: "D",
            path: "prisma/migrations/20260819120000_unapplied/migration.sql",
          })}\0`,
          applied,
        }),
      ).toThrow(/pending \(added\) set is empty/);
      // `--no-renames` emits delete+add. Parser fail-closes on R/C; dormant
      // classifier rename handling is still reachable via `entries`.
      expect(() =>
        parseGitRawDiff(
          `:100644 100644 ${BLOB_OID_B} ${BLOB_OID_A} R100\0prisma/migrations/20260717023105_baseline/migration.sql\0prisma/migrations/20260819120000_renamed/migration.sql\0`,
        ),
      ).toThrow(/rename\/copy/);
      expect(() =>
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({
            status: "D",
            path: "prisma/migrations/20260717023105_baseline/migration.sql",
          })}\0${rawRecord({
            status: "A",
            path: "prisma/migrations/20260819120000_renamed/migration.sql",
          })}\0`,
          applied,
        }),
      ).toThrow(/deleted already-applied/);
      expect(
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({
            status: "D",
            path: "prisma/migrations/20260819120000_old/migration.sql",
          })}\0${rawRecord({
            status: "A",
            path: "prisma/migrations/20260819120000_new/migration.sql",
          })}\0`,
          applied,
        }).pending,
      ).toEqual(["20260819120000_new"]);
      expect(() =>
        classifyTrustedMigrationDiff({
          entries: [
            {
              status: "R",
              path: "prisma/migrations/20260717023105_baseline/migration.sql",
              newPath:
                "prisma/migrations/20260819120000_renamed/migration.sql",
              dstMode: GIT_MODE_REGULAR_BLOB,
              dstOid: BLOB_OID_A,
            },
          ],
          applied,
        }),
      ).toThrow(/deleted already-applied/);
      expect(
        classifyTrustedMigrationDiff({
          entries: [
            {
              status: "R",
              path: "prisma/migrations/20260819120000_old/migration.sql",
              newPath: "prisma/migrations/20260819120000_new/migration.sql",
              dstMode: GIT_MODE_REGULAR_BLOB,
              dstOid: BLOB_OID_A,
            },
          ],
          applied,
        }).pending,
      ).toEqual(["20260819120000_new"]);
      expect(
        classifyTrustedMigrationDiff({
          rawDiff: "",
          applied,
        }),
      ).toEqual({
        pending: [],
        schemaChanged: false,
        migrationsChanged: false,
        blobOids: [],
      });
      expect(
        parseGitRawDiff(
          `${rawRecord({ status: "A", path: "prisma/schema.prisma" })}\0`,
        ),
      ).toEqual([
        {
          status: "A",
          path: "prisma/schema.prisma",
          srcMode: "000000",
          dstMode: GIT_MODE_REGULAR_BLOB,
          srcOid: ZERO_OID,
          dstOid: BLOB_OID_A,
        },
      ]);
      expect(() =>
        classifyTrustedMigrationDiff({
          nameStatus: "A\0prisma/schema.prisma\0",
          applied,
        }),
      ).toThrow(/name-status diffs are not accepted/);
    });

    it("rejects tab/newline/quote/non-ASCII paths under prisma/migrations (fail closed, not a no-op)", () => {
      const applied = ["20260717023105_baseline"];
      const unusual: Array<[string, string]> = [
        ["tab", "prisma/migrations/probe\t.txt"],
        ["newline", "prisma/migrations/probe\n.txt"],
        ["quote", 'prisma/migrations/probe".txt'],
        ["non-ASCII", "prisma/migrations/probe\u00e9.txt"],
      ];
      for (const [label, file] of unusual) {
        const rawDiff = `${rawRecord({ status: "A", path: file })}\0`;
        expect(parseGitRawDiff(rawDiff), label).toEqual([
          {
            status: "A",
            path: file,
            srcMode: "000000",
            dstMode: GIT_MODE_REGULAR_BLOB,
            srcOid: ZERO_OID,
            dstOid: BLOB_OID_A,
          },
        ]);
        expect(
          () => classifyTrustedMigrationDiff({ rawDiff, applied }),
          label,
        ).toThrow(/unclassifiable path under prisma\/migrations/);
      }
      // Non-`-z` git quotes unusual pathnames. That quoted stream is not
      // NUL-delimited records; the parser must fail closed, not treat the
      // quoted path as out-of-scope `other` and return a no-op.
      const quotedNonZ = `A\t"prisma/migrations/probe\\t.txt"\n`;
      expect(() => parseGitRawDiff(quotedNonZ)).toThrow(
        /malformed git raw-diff/,
      );
      expect(() =>
        classifyTrustedMigrationDiff({ rawDiff: quotedNonZ, applied }),
      ).toThrow(/malformed git raw-diff/);
      expect(
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({ status: "A", path: "src/outside.ts" })}\0`,
          applied,
        }),
      ).toEqual({
        pending: [],
        schemaChanged: false,
        migrationsChanged: false,
        blobOids: [],
      });
    });

    it("fails closed on adversarial siblings next to a valid migration dir; canonical layout and lock pass", () => {
      const applied = ["20260717023105_baseline"];
      const validDir = "20260819120000_probe";
      const validPath = `prisma/migrations/${validDir}/migration.sql`;
      const validRaw = `${rawRecord({ status: "A", path: validPath })}\0`;
      const lockRaw = `${rawRecord({ status: "A", path: MIGRATION_LOCK_PATH })}\0`;

      expect(MIGRATION_FILE_RE).toEqual(
        /^prisma\/migrations\/([0-9]{14}_[A-Za-z0-9_]+)\/migration\.sql$/,
      );
      expect(migrationPathKind(validPath)).toEqual({
        kind: "migration",
        path: validPath,
        name: validDir,
      });
      expect(migrationPathKind(MIGRATION_LOCK_PATH)).toEqual({
        kind: "lock",
        path: MIGRATION_LOCK_PATH,
      });
      expect(migrationPathKind("prisma/schema.prisma")).toEqual({
        kind: "schema",
        path: "prisma/schema.prisma",
      });

      expect(
        classifyTrustedMigrationDiff({ rawDiff: validRaw, applied }),
      ).toEqual({
        pending: [validDir],
        schemaChanged: false,
        migrationsChanged: true,
        blobOids: [
          {
            path: validPath,
            oid: BLOB_OID_A,
            kind: "migration",
            name: validDir,
          },
        ],
      });
      expect(
        classifyTrustedMigrationDiff({
          rawDiff: `${validRaw}${lockRaw.slice(0, -1)}\0`,
          applied,
        }),
      ).toEqual({
        pending: [validDir],
        schemaChanged: false,
        migrationsChanged: true,
        blobOids: [
          {
            path: validPath,
            oid: BLOB_OID_A,
            kind: "migration",
            name: validDir,
          },
          {
            path: MIGRATION_LOCK_PATH,
            oid: BLOB_OID_A,
            kind: "lock",
          },
        ],
      });
      expect(() =>
        classifyTrustedMigrationDiff({
          rawDiff: lockRaw,
          applied,
        }),
      ).toThrow(/pending \(added\) set is empty/);

      const siblings: Array<[string, string]> = [
        ["backslash", `prisma/migrations/${validDir}\\migration.sql`],
        [
          "backslash-tab",
          `prisma/migrations/${validDir}\\ignored\t.sql`,
        ],
        ["tab", `prisma/migrations/${validDir}\tignored.sql`],
        ["newline", `prisma/migrations/${validDir}\nignored.sql`],
        ["quote", `prisma/migrations/${validDir}"ignored.sql`],
        [
          "non-ASCII",
          `prisma/migrations/20260819120000_prob\u00e9/migration.sql`,
        ],
        ["nested-subdir", `prisma/migrations/${validDir}/nested/migration.sql`],
        ["bad-charset", `prisma/migrations/${validDir}-dash/migration.sql`],
      ];
      for (const [label, sibling] of siblings) {
        const siblingRaw = `${rawRecord({ status: "A", path: sibling })}\0`;
        expect(parseGitRawDiff(siblingRaw), label).toEqual([
          {
            status: "A",
            path: sibling,
            srcMode: "000000",
            dstMode: GIT_MODE_REGULAR_BLOB,
            srcOid: ZERO_OID,
            dstOid: BLOB_OID_A,
          },
        ]);
        expect(migrationPathKind(sibling).kind, label).toBe("other");
        expect(
          () =>
            classifyTrustedMigrationDiff({
              rawDiff: siblingRaw,
              applied,
            }),
          `${label} alone`,
        ).toThrow(/unclassifiable path under prisma\/migrations/);
        expect(
          () =>
            classifyTrustedMigrationDiff({
              rawDiff: `${validRaw}${siblingRaw}`,
              applied,
            }),
          `${label} paired with valid dir`,
        ).toThrow(/unclassifiable path under prisma\/migrations/);
      }
    });

    it("mutation: re-introducing backslash normalization or a prefix allowlist would false-green adversarial siblings", () => {
      const applied: string[] = [];
      const validDir = "20260819120000_probe";
      const validPath = `prisma/migrations/${validDir}/migration.sql`;
      const backslashAlias = `prisma/migrations/${validDir}\\migration.sql`;
      const nestedSibling = `prisma/migrations/${validDir}/nested/migration.sql`;

      expect(() =>
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({ status: "A", path: backslashAlias })}\0`,
          applied,
        }),
      ).toThrow(/unclassifiable path under prisma\/migrations/);
      expect(() =>
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({ status: "A", path: nestedSibling })}\0`,
          applied,
        }),
      ).toThrow(/unclassifiable path under prisma\/migrations/);
      expect(
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({ status: "A", path: validPath })}\0`,
          applied,
        }).pending,
      ).toEqual([validDir]);

      // Mutated production: restore `\` → `/`. The sibling collapses onto
      // the canonical migration file and the gate would go green.
      const slashAliased = backslashAlias.replace(/\\/g, "/");
      expect(slashAliased).toBe(validPath);
      expect(migrationPathKind(slashAliased)).toEqual({
        kind: "migration",
        path: validPath,
        name: validDir,
      });
      expect(
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({ status: "A", path: slashAliased })}\0`,
          applied,
        }).pending,
      ).toEqual([validDir]);

      // Mutated production: loosen the allowlist to startsWith + split.
      // Nested/odd paths would be accepted as the first path segment.
      function prefixKind(file: string): { kind: string; name?: string } {
        const p = String(file);
        if (!p.startsWith("prisma/migrations/")) {
          return { kind: "other" };
        }
        if (p === MIGRATION_LOCK_PATH) return { kind: "lock" };
        const name = p.slice("prisma/migrations/".length).split("/")[0];
        return { kind: "migration", name };
      }
      expect(prefixKind(nestedSibling)).toEqual({
        kind: "migration",
        name: validDir,
      });
      expect(prefixKind(backslashAlias).kind).toBe("migration");
      expect(migrationPathKind(nestedSibling).kind).toBe("other");
      expect(migrationPathKind(backslashAlias).kind).toBe("other");

      const src = readFileSync(
        resolve(process.cwd(), "scripts/neon-rehearsal-rollback.mjs"),
        "utf8",
      );
      const normStart = src.indexOf("function normalizeRepoPath");
      const kindStart = src.indexOf("export function migrationPathKind");
      const treeStart = src.indexOf("function isMigrationsTreePath");
      expect(normStart).toBeGreaterThan(-1);
      expect(kindStart).toBeGreaterThan(normStart);
      expect(treeStart).toBeGreaterThan(kindStart);
      const normBody = src.slice(normStart, kindStart);
      expect(normBody).not.toContain('replace(/\\\\/g, "/")');
      expect(normBody).not.toContain("replace(/\\\\/g, '/')");
      expect(normBody).not.toContain('replaceAll("\\\\", "/")');
      expect(normBody).not.toContain("replaceAll('\\\\', '/')");
      const kindBody = src.slice(kindStart, treeStart);
      expect(kindBody).toMatch(/MIGRATION_FILE_RE\.exec\(p\)/);
      expect(kindBody).toMatch(/match\[1\]/);
      expect(kindBody).not.toMatch(/split\(["']\/["']\)/);
      expect(kindBody).not.toMatch(/startsWith\(MIGRATIONS_PREFIX\)/);
      expect(src).toContain(
        "^prisma\\/migrations\\/([0-9]{14}_[A-Za-z0-9_]+)\\/migration\\.sql$",
      );
    });

    it("mutation: NUL-delimited parse and in-scope fail-closed are load-bearing", () => {
      const src = readFileSync(
        resolve(process.cwd(), "scripts/neon-rehearsal-rollback.mjs"),
        "utf8",
      );
      const parseStart = src.indexOf("export function parseGitRawDiff");
      const parseEnd = src.indexOf("export function describeGitMode");
      expect(parseStart).toBeGreaterThan(-1);
      expect(parseEnd).toBeGreaterThan(parseStart);
      const parseBody = src.slice(parseStart, parseEnd);
      expect(parseBody).toMatch(/\.split\("\\0"\)/);
      expect(parseBody).not.toMatch(/split\(\/\^?\\r\?\\n\/\)/);
      expect(parseBody).not.toMatch(/\.split\("\\t"\)/);
      expect(parseBody).toMatch(/status === "R" \|\| status === "C"/);
      expect(parseBody).toMatch(/GIT_RAW_META_RE/);
      expect(parseBody).toMatch(/short git raw-diff record/);

      const failClosedStart = src.indexOf("function isMigrationsTreePath");
      const classifyEnd = src.indexOf("export function isPresentTimestamp");
      expect(failClosedStart).toBeGreaterThan(-1);
      expect(classifyEnd).toBeGreaterThan(failClosedStart);
      const classifyBody = src.slice(failClosedStart, classifyEnd);
      expect(classifyBody).toMatch(
        /unclassifiable path under prisma\/migrations/,
      );
      expect(classifyBody).toMatch(/failClosedIfUnclassifiableInScope/);
      expect(classifyBody).toMatch(/isMigrationsTreePath/);
      expect(classifyBody).toMatch(/MIGRATIONS_PREFIX/);
      expect(classifyBody).toMatch(/assertRegularBlobMode/);
      expect(classifyBody).toMatch(/recordAcceptedBlobOid/);
    });

    it("existing committed migrations are canonical-name regular blobs", () => {
      const listed = execFileSync(
        "git",
        ["ls-files", "-s", "--", "prisma/migrations"],
        { encoding: "utf8", cwd: process.cwd() },
      );
      const rows = listed
        .split("\n")
        .map((line) => line.trimEnd())
        .filter(Boolean);
      const migrationFiles = rows.filter((line) =>
        /\/migration\.sql$/.test(line),
      );
      expect(migrationFiles.length).toBeGreaterThanOrEqual(86);
      for (const line of migrationFiles) {
        expect(line).toMatch(
          /^100644 [0-9a-f]{40} 0\tprisma\/migrations\/[0-9]{14}_[A-Za-z0-9_]+\/migration\.sql$/,
        );
      }
      const lock = rows.filter((line) =>
        line.endsWith("prisma/migrations/migration_lock.toml"),
      );
      expect(lock).toHaveLength(1);
      expect(lock[0]).toMatch(/^100644 [0-9a-f]{40} 0\t/);
    });
  });

  describe("regular-blob mode + overlay OID binding (#1529 r9)", () => {
    function gitIn(
      cwd: string,
      args: string[],
      opts: { input?: string } = {},
    ): string {
      return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        input: opts.input,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "r9",
          GIT_AUTHOR_EMAIL: "r9@example.test",
          GIT_COMMITTER_NAME: "r9",
          GIT_COMMITTER_EMAIL: "r9@example.test",
          GIT_TERMINAL_PROMPT: "0",
        },
      });
    }

    function initRawRepo(): string {
      const dir = tempDir();
      gitIn(dir, ["init", "-b", "main"]);
      gitIn(dir, ["config", "user.email", "r9@example.test"]);
      gitIn(dir, ["config", "user.name", "r9"]);
      gitIn(dir, ["config", "commit.gpgsign", "false"]);
      gitIn(dir, ["config", "core.autocrlf", "false"]);
      gitIn(dir, ["config", "core.filemode", "true"]);
      mkdirSync(join(dir, "prisma", "migrations"), { recursive: true });
      writeFileSync(join(dir, "prisma", "schema.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(
        join(dir, "prisma", "migrations", "migration_lock.toml"),
        'provider = "postgresql"\n',
      );
      writeFileSync(join(dir, "gate-target.sql"), "-- baseline safe\nSELECT 1;\n");
      gitIn(dir, ["add", "prisma", "gate-target.sql"]);
      gitIn(dir, ["commit", "--no-verify", "-m", "baseline"]);
      return dir;
    }

    function rawDiff(dir: string, range = "HEAD~1..HEAD"): string {
      return execFileSync(
        "git",
        [
          "diff",
          "--raw",
          "-z",
          "--no-renames",
          "--abbrev=40",
          range,
          "--",
          "prisma/migrations",
          "prisma/schema.prisma",
        ],
        { cwd: dir, encoding: "utf8" },
      );
    }

    const probeName = "20260819120000_probe";
    const probePath = `prisma/migrations/${probeName}/migration.sql`;

    it("canonical-name symlink (120000) fails closed", () => {
      const dir = initRawRepo();
      mkdirSync(join(dir, "prisma", "migrations", probeName), { recursive: true });
      symlinkSync(
        "../../../gate-target.sql",
        join(dir, probePath),
      );
      writeFileSync(join(dir, "gate-target.sql"), "-- PR-modified payload\nDROP TABLE x;\n");
      gitIn(dir, ["add", "prisma/migrations", "gate-target.sql"]);
      gitIn(dir, ["commit", "--no-verify", "-m", "symlink probe"]);
      const listed = gitIn(dir, ["ls-files", "-s", "--", probePath]);
      expect(listed).toMatch(/^120000 /);
      const dump = rawDiff(dir);
      const parsed = parseGitRawDiff(dump);
      expect(parsed.some((entry) => entry.path === probePath)).toBe(true);
      expect(parsed.find((entry) => entry.path === probePath)?.dstMode).toBe(
        GIT_MODE_SYMLINK,
      );
      expect(() =>
        classifyTrustedMigrationDiff({ rawDiff: dump, applied: [] }),
      ).toThrow(/not a regular blob[\s\S]*symlink|dst-mode "120000"/);
    });

    it("canonical-name gitlink (160000) fails closed", () => {
      const dir = initRawRepo();
      const sub = join(dir, ".sub-tmp");
      mkdirSync(sub, { recursive: true });
      gitIn(sub, ["init", "-b", "main"]);
      gitIn(sub, ["config", "user.email", "r9@example.test"]);
      gitIn(sub, ["config", "user.name", "r9"]);
      gitIn(sub, ["config", "commit.gpgsign", "false"]);
      writeFileSync(join(sub, "x"), "x\n");
      gitIn(sub, ["add", "x"]);
      gitIn(sub, ["commit", "--no-verify", "-m", "sub"]);
      const sha = gitIn(sub, ["rev-parse", "HEAD"]).trim();
      mkdirSync(join(dir, "prisma", "migrations", probeName), { recursive: true });
      gitIn(dir, [
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${sha},${probePath}`,
      ]);
      gitIn(dir, ["commit", "--no-verify", "-m", "gitlink probe"]);
      rmSync(sub, { recursive: true, force: true });
      const listed = gitIn(dir, ["ls-files", "-s", "--", probePath]);
      expect(listed).toMatch(/^160000 /);
      const dump = rawDiff(dir);
      expect(parseGitRawDiff(dump).find((entry) => entry.path === probePath)?.dstMode).toBe(
        GIT_MODE_GITLINK,
      );
      expect(() =>
        classifyTrustedMigrationDiff({ rawDiff: dump, applied: [] }),
      ).toThrow(/not a regular blob[\s\S]*gitlink|dst-mode "160000"/);
    });

    it("canonical-name regular blob (100644) passes and records the dst OID", () => {
      const dir = initRawRepo();
      mkdirSync(join(dir, "prisma", "migrations", probeName), { recursive: true });
      writeFileSync(join(dir, probePath), "-- regular\nSELECT 1;\n");
      gitIn(dir, ["add", probePath]);
      gitIn(dir, ["commit", "--no-verify", "-m", "regular blob"]);
      const listed = gitIn(dir, ["ls-files", "-s", "--", probePath]);
      expect(listed).toMatch(/^100644 /);
      const dump = rawDiff(dir);
      const classified = classifyTrustedMigrationDiff({
        rawDiff: dump,
        applied: [],
      });
      expect(classified.pending).toEqual([probeName]);
      expect(classified.blobOids).toEqual([
        {
          path: probePath,
          oid: classified.blobOids[0]?.oid,
          kind: "migration",
          name: probeName,
        },
      ]);
      expect(classified.blobOids[0]?.oid).toMatch(/^[0-9a-f]{40}$/);
      expect(
        hashWorkingTreeBlob(probePath, { cwd: dir }),
      ).toBe(classified.blobOids[0]?.oid);
      expect(() =>
        assertOverlayBlobOids(classified.blobOids, { cwd: dir }),
      ).not.toThrow();
    });

    it("blob-OID mismatch after overlay fails closed", () => {
      const dir = initRawRepo();
      mkdirSync(join(dir, "prisma", "migrations", probeName), { recursive: true });
      writeFileSync(join(dir, probePath), "-- rehearsed\nSELECT 1;\n");
      gitIn(dir, ["add", probePath]);
      gitIn(dir, ["commit", "--no-verify", "-m", "regular blob"]);
      const classified = classifyTrustedMigrationDiff({
        rawDiff: rawDiff(dir),
        applied: [],
      });
      writeFileSync(join(dir, probePath), "-- swapped after overlay\nDROP TABLE x;\n");
      expect(lstatSync(join(dir, probePath)).isFile()).toBe(true);
      expect(() =>
        assertOverlayBlobOids(classified.blobOids, { cwd: dir }),
      ).toThrow(/overlay blob OID mismatch/);
    });

    it("executable-mode (100755) at a migration path fails closed", () => {
      const dir = initRawRepo();
      mkdirSync(join(dir, "prisma", "migrations", probeName), { recursive: true });
      const abs = join(dir, probePath);
      writeFileSync(abs, "-- executable\nSELECT 1;\n");
      chmodSync(abs, 0o755);
      gitIn(dir, ["add", probePath]);
      gitIn(dir, ["commit", "--no-verify", "-m", "executable blob"]);
      const listed = gitIn(dir, ["ls-files", "-s", "--", probePath]);
      expect(listed).toMatch(/^100755 /);
      const dump = rawDiff(dir);
      expect(parseGitRawDiff(dump).find((entry) => entry.path === probePath)?.dstMode).toBe(
        GIT_MODE_EXECUTABLE,
      );
      expect(() =>
        classifyTrustedMigrationDiff({ rawDiff: dump, applied: [] }),
      ).toThrow(/not a regular blob[\s\S]*executable|dst-mode "100755"/);
    });

    it("mutation: removing the mode check would false-green a canonical-name symlink", () => {
      const dir = initRawRepo();
      mkdirSync(join(dir, "prisma", "migrations", probeName), { recursive: true });
      symlinkSync("../../../gate-target.sql", join(dir, probePath));
      gitIn(dir, ["add", probePath]);
      gitIn(dir, ["commit", "--no-verify", "-m", "symlink"]);
      const dump = rawDiff(dir);
      expect(() =>
        classifyTrustedMigrationDiff({ rawDiff: dump, applied: [] }),
      ).toThrow(/not a regular blob/);
      const rewritten = parseGitRawDiff(dump).map((entry) =>
        entry.path === probePath
          ? { ...entry, dstMode: GIT_MODE_REGULAR_BLOB }
          : entry,
      );
      expect(
        classifyTrustedMigrationDiff({ entries: rewritten, applied: [] }).pending,
      ).toEqual([probeName]);
      expect(() =>
        assertRegularBlobMode(GIT_MODE_SYMLINK, "A", probePath),
      ).toThrow(/symlink/);
      const src = readFileSync(
        resolve(process.cwd(), "scripts/neon-rehearsal-rollback.mjs"),
        "utf8",
      );
      const modeStart = src.indexOf("export function describeGitMode");
      const hashStart = src.indexOf("export function hashWorkingTreeBlob");
      expect(modeStart).toBeGreaterThan(-1);
      expect(hashStart).toBeGreaterThan(modeStart);
      const modeBody = src.slice(modeStart, hashStart);
      expect(modeBody).toMatch(/export function assertRegularBlobMode/);
      expect(modeBody).toMatch(/GIT_MODE_REGULAR_BLOB/);
      expect(modeBody).toMatch(/GIT_MODE_SYMLINK/);
      expect(modeBody).toMatch(/GIT_MODE_GITLINK/);
      expect(modeBody).toMatch(/GIT_MODE_EXECUTABLE/);
      expect(modeBody).toMatch(/GIT_MODE_TREE/);
    });

    it("mutation: removing the OID binding would false-green swapped overlay bytes", () => {
      const dir = initRawRepo();
      mkdirSync(join(dir, "prisma", "migrations", probeName), { recursive: true });
      writeFileSync(join(dir, probePath), "-- rehearsed\nSELECT 1;\n");
      gitIn(dir, ["add", probePath]);
      gitIn(dir, ["commit", "--no-verify", "-m", "regular"]);
      const classified = classifyTrustedMigrationDiff({
        rawDiff: rawDiff(dir),
        applied: [],
      });
      expect(classified.pending).toEqual([probeName]);
      writeFileSync(join(dir, probePath), "-- production-only payload\nDROP TABLE x;\n");
      expect(() =>
        assertOverlayBlobOids(classified.blobOids, { cwd: dir }),
      ).toThrow(/overlay blob OID mismatch/);
      const src = readFileSync(
        resolve(process.cwd(), "scripts/neon-rehearsal-rollback.mjs"),
        "utf8",
      );
      expect(src).toMatch(/export function assertOverlayBlobOids/);
      expect(src).toMatch(/overlay blob OID mismatch/);
      expect(src).toMatch(/hashWorkingTreeBlob/);
      expect(src).toContain("assert-overlay-blob-oids");
    });

    it("hashWorkingTreeBlob mismatches smudged $Id working-tree bytes (dropping --no-filters would wrongly match the clean blob OID)", () => {
      const dir = initRawRepo();
      writeFileSync(
        join(dir, ".gitattributes"),
        "prisma/migrations/**/migration.sql ident\n",
      );
      mkdirSync(join(dir, "prisma", "migrations", probeName), { recursive: true });
      writeFileSync(join(dir, probePath), "$Id$\nSELECT 1;\n");
      gitIn(dir, ["add", ".gitattributes", probePath]);
      gitIn(dir, ["commit", "--no-verify", "-m", "ident smudge probe"]);
      const listed = gitIn(dir, ["ls-files", "-s", "--", probePath]);
      expect(listed).toMatch(/^100644 /);
      const recordedOid = listed.split(/\s+/)[1];
      expect(recordedOid).toMatch(/^[0-9a-f]{40}$/);
      writeFileSync(
        join(dir, probePath),
        `$Id: ${recordedOid} $\nSELECT 1;\n`,
      );
      const onDisk = readFileSync(join(dir, probePath), "utf8");
      expect(onDisk).toMatch(/\$Id: [0-9a-f]{40} \$/);
      const cleanOid = gitIn(dir, ["hash-object", "--", probePath]).trim();
      expect(cleanOid).toBe(recordedOid);
      const rawOid = hashWorkingTreeBlob(probePath, { cwd: dir });
      expect(rawOid).toMatch(/^[0-9a-f]{40}$/);
      expect(rawOid).not.toBe(recordedOid);
    });

    it("short/malformed raw records and abbreviated OIDs fail closed", () => {
      expect(() => parseGitRawDiff(":100644 100644 deadbeef\0path\0")).toThrow(
        /malformed git raw-diff/,
      );
      expect(() =>
        parseGitRawDiff(
          `:000000 100644 ${ZERO_OID} ${BLOB_OID_A} A`,
        ),
      ).toThrow(/short git raw-diff record/);
      expect(() =>
        parseGitRawDiff(
          `:000000 100644 deadbee ${BLOB_OID_A} A\0${probePath}\0`,
        ),
      ).toThrow(/malformed git raw-diff/);
      expect(() =>
        classifyTrustedMigrationDiff({
          rawDiff: `${rawRecord({
            status: "A",
            path: probePath,
            dstMode: "040000",
          })}\0`,
          applied: [],
        }),
      ).toThrow(/not a regular blob[\s\S]*tree/);
    });

    // #1529 r10 — checkout-transformation class: a .gitattributes conversion
    // makes production check out different bytes than the OID-bound blob. The
    // end-state check-attr on the merge-ref tree closes it (split-PR/pre-existing
    // included). assertOverlayBlobOids alone does NOT catch these (mode/OID pass);
    // assertNoConversionAttrs is the load-bearing guard.
    function commitAcceptedMigrationWithAttributes(
      attrFileRelPath: string | null,
      attrContent: string,
    ): { dir: string; blobOids: unknown } {
      const dir = initRawRepo();
      mkdirSync(join(dir, "prisma", "migrations", probeName), {
        recursive: true,
      });
      writeFileSync(join(dir, probePath), "-- regular\nSELECT 1;\n");
      if (attrFileRelPath) {
        const abs = join(dir, attrFileRelPath);
        mkdirSync(join(abs, ".."), { recursive: true });
        writeFileSync(abs, attrContent);
        gitIn(dir, ["add", attrFileRelPath]);
      }
      gitIn(dir, ["add", probePath]);
      gitIn(dir, ["commit", "--no-verify", "-m", "accepted migration + attrs"]);
      const classified = classifyTrustedMigrationDiff({
        rawDiff: rawDiff(dir),
        applied: [],
      });
      // Sanity: the migration is accepted (mode/OID fine) — the attribute file
      // is out of the migrations pathspec, so only the conversion check catches it.
      expect(classified.pending).toEqual([probeName]);
      return { dir, blobOids: classified.blobOids };
    }

    function expectRootAttrFailsClosed(attr: string): void {
      const { dir, blobOids } = commitAcceptedMigrationWithAttributes(
        ".gitattributes",
        `prisma/migrations/**/migration.sql ${attr}\n`,
      );
      // mode/OID binding is satisfied — the class is only caught by check-attr
      expect(() =>
        assertOverlayBlobOids(blobOids as never, { cwd: dir }),
      ).not.toThrow();
      expect(() =>
        assertNoConversionAttrs({ attrSource: "HEAD", cwd: dir }),
      ).toThrow(/working-tree attribute set in HEAD/);
    }

    const oldGitSpawn = ((
      command: string,
      args: readonly string[],
      options: Parameters<typeof spawnSync>[2],
    ): ReturnType<typeof spawnSync> => {
      if (args.some((arg) => arg.startsWith("--attr-source="))) {
        return {
          status: 129,
          stdout: "",
          stderr: "unknown option: attr-source",
          pid: 1,
          output: [null, "", "unknown option: attr-source"],
          signal: null,
        } as ReturnType<typeof spawnSync>;
      }
      return spawnSync(command, [...args], options);
    }) as typeof spawnSync;

    it("detects supported --attr-source deterministically with one harmless probe", () => {
      const calls: string[][] = [];
      const supported = gitSupportsAttrSource("HEAD", {
        spawnImpl: ((_command: string, args: readonly string[]) => {
          calls.push([...args]);
          return { status: 0, stdout: "", stderr: "" } as ReturnType<typeof spawnSync>;
        }) as typeof spawnSync,
      });
      expect(supported).toBe(true);
      expect(calls).toEqual([
        ["--attr-source=HEAD", "check-attr", "ident", "--", ".gitattributes"],
      ]);
    });

    it("detects unsupported --attr-source deterministically with one harmless probe", () => {
      const calls: string[][] = [];
      const supported = gitSupportsAttrSource("HEAD", {
        spawnImpl: ((_command: string, args: readonly string[]) => {
          calls.push([...args]);
          return {
            status: 129,
            stdout: "",
            stderr: "unknown option: attr-source",
          } as ReturnType<typeof spawnSync>;
        }) as typeof spawnSync,
      });
      expect(supported).toBe(false);
      expect(calls).toHaveLength(1);
    });

    it("older Git fallback refuses an active conversion attribute", () => {
      const { dir } = commitAcceptedMigrationWithAttributes(
        ".gitattributes",
        "prisma/migrations/**/migration.sql ident\n",
      );
      expect(() =>
        assertNoConversionAttrs({
          attrSource: "HEAD",
          cwd: dir,
          spawnImpl: oldGitSpawn,
        }),
      ).toThrow(/working-tree attribute set in HEAD: ident/);
    });

    it("older Git fallback accepts a committed tree with no conversion attributes", () => {
      const { dir } = commitAcceptedMigrationWithAttributes(null, "");
      expect(() =>
        assertNoConversionAttrs({
          attrSource: "HEAD",
          cwd: dir,
          spawnImpl: oldGitSpawn,
        }),
      ).not.toThrow();
    });

    it("root .gitattributes 'ident' on an accepted migration fails closed (dropping assert-no-conversion-attrs would false-green production smudge)", () => {
      expectRootAttrFailsClosed("ident");
    });

    it("root .gitattributes 'text' on an accepted migration fails closed", () => {
      expectRootAttrFailsClosed("text");
    });

    it("root .gitattributes 'eol=crlf' on an accepted migration fails closed", () => {
      expectRootAttrFailsClosed("eol=crlf");
    });

    it("prisma/.gitattributes filter driver fails closed", () => {
      const { dir, blobOids } = commitAcceptedMigrationWithAttributes(
        join("prisma", ".gitattributes"),
        "migrations/**/migration.sql filter=secret\n",
      );
      expect(() =>
        assertNoConversionAttrs({
          attrSource: "HEAD",
          cwd: dir,
        }),
      ).toThrow(/working-tree attribute set in HEAD: filter/);
    });

    it("a nested prisma/migrations/.gitattributes is already rejected by the round-8 allowlist (unclassifiable in-scope)", () => {
      const dir = initRawRepo();
      mkdirSync(join(dir, "prisma", "migrations", probeName), {
        recursive: true,
      });
      writeFileSync(join(dir, probePath), "-- regular\nSELECT 1;\n");
      writeFileSync(
        join(dir, "prisma", "migrations", ".gitattributes"),
        "*/migration.sql ident\n",
      );
      gitIn(dir, ["add", "prisma/migrations"]);
      gitIn(dir, ["commit", "--no-verify", "-m", "nested attrs"]);
      // A .gitattributes under prisma/migrations is not an allowlisted migration
      // file; classification fails closed before any conversion check is needed.
      expect(() =>
        classifyTrustedMigrationDiff({ rawDiff: rawDiff(dir), applied: [] }),
      ).toThrow(/unclassifiable path under prisma\/migrations/);
    });

    it("an accepted migration with no conversion attribute passes", () => {
      const { dir, blobOids } = commitAcceptedMigrationWithAttributes(
        null,
        "",
      );
      expect(() =>
        assertNoConversionAttrs({
          attrSource: "HEAD",
          cwd: dir,
        }),
      ).not.toThrow();
    });

    it("assert-no-conversion-attrs fails closed if --attr-source is unusable (never falls back to the worktree)", () => {
      const { dir } = commitAcceptedMigrationWithAttributes(null, "");
      expect(() =>
        assertNoConversionAttrs({
          attrSource: "definitely-not-a-real-ref",
          cwd: dir,
        }),
      ).toThrow(/fail closed/);
    });

    it("root .gitattributes targeting an UNCHANGED migration_lock.toml fails closed (enumerates the tree, not the ledger)", () => {
      // The residual round-10's first cut missed: the lock file is not in the
      // diff/ledger, but production materializes it. Control A must enumerate
      // every consumed migration file from refs/pr-merge, not just changes.
      const { dir } = commitAcceptedMigrationWithAttributes(
        ".gitattributes",
        "prisma/migrations/migration_lock.toml working-tree-encoding=UTF-16LE\n",
      );
      expect(() =>
        assertNoConversionAttrs({ attrSource: "HEAD", cwd: dir }),
      ).toThrow(/migration_lock\.toml[\s\S]*working-tree-encoding/);
    });
  });

  describe("ledger capture helpers (continued)", () => {
    const env = { DATABASE_URL: "postgres://rehearsal.example/neondb" };

    it("assert-ledger-applied requires the pending set recorded applied", async () => {
      const dir = tempDir();
      writeLedgerCapture(dir, {
        pending: ["20260819120000_add_foo"],
        applied: ["20260717023105_baseline"],
      });
      await expect(
        runAssertLedgerApplied({
          dir,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [prismaMigrationRow("20260717023105_baseline", 0)],
          }),
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/missing from _prisma_migrations/);
      await expect(
        runAssertLedgerApplied({
          dir,
          query: rehearsalQuery({
            exists: true,
            appliedRows: [
              prismaMigrationRow("20260717023105_baseline", 0),
              prismaMigrationRow("20260819120000_add_foo", 1),
            ],
          }),
          env,
          log: () => {},
        }),
      ).resolves.toMatchObject({ pending: ["20260819120000_add_foo"] });
    });

    it("restore-ledger deletes pending rows and requires the baseline applied set", async () => {
      const dir = tempDir();
      writeLedgerCapture(dir, {
        pending: ["20260819120000_add_foo"],
        applied: ["20260717023105_baseline"],
      });
      let deleted = false;
      const baseline = [prismaMigrationRow("20260717023105_baseline", 0)];
      const postApply = [
        ...baseline,
        prismaMigrationRow("20260819120000_add_foo", 1),
      ];
      const query = async (sql: string) => {
        if (/^\s*DELETE\s+FROM\s+(?:public\.)?"_prisma_migrations"/i.test(sql)) {
          deleted = true;
          return { rows: [] };
        }
        return rehearsalQuery({
          exists: true,
          appliedRows: deleted ? baseline : postApply,
        })(sql);
      };
      const out = await runRestoreLedger({
        dir,
        query,
        env,
        log: () => {},
      });
      expect(deleted).toBe(true);
      expect(out.liveApplied).toEqual(["20260717023105_baseline"]);
      expect(sqlForLedgerDelete(["20260819120000_add_foo"])).toMatch(
        /DELETE FROM "_prisma_migrations"/,
      );
      expect(
        sqlForLedgerDeleteIds(["c0ffee00-0000-4000-8000-000000000001"]),
      ).toMatch(/DELETE FROM public\."_prisma_migrations" WHERE id IN/);
    });

    it("assert-capture-nonempty accepts a full schema capture and a ledger snapshot", () => {
      const schemaDir = tempDir();
      writeFullSchemaCapture(schemaDir);
      expect(runAssertCaptureNonempty({ dir: schemaDir, log: () => {} }).kind).toBe(
        "schema",
      );
      const ledgerDir = tempDir();
      writeLedgerCapture(ledgerDir);
      expect(runAssertCaptureNonempty({ dir: ledgerDir, log: () => {} }).kind).toBe(
        "ledger",
      );
      const emptyDir = tempDir();
      writeFileSync(join(emptyDir, "pre-apply-schema.sql"), "");
      expect(() => runAssertCaptureNonempty({ dir: emptyDir, log: () => {} })).toThrow(
        /empty/,
      );
    });
  });

  describe("appliedNamesFromRows / newlyAppliedMigrationNames", () => {
    it("reads migration_name from pg-shaped rows and diffs the applied set", () => {
      const before = appliedNamesFromRows([
        prismaMigrationRow("20260717023105_baseline", 0),
      ]);
      const after = appliedNamesFromRows([
        prismaMigrationRow("20260717023105_baseline", 0),
        prismaMigrationRow("20260817210000_crm_kernel_p1_subject_registry", 1),
      ]);
      expect(before).toEqual(["20260717023105_baseline"]);
      expect(newlyAppliedMigrationNames(before, after)).toEqual([
        "20260817210000_crm_kernel_p1_subject_registry",
      ]);
    });

    it("fails closed on a non-array or a row without migration_name", () => {
      expect(() => appliedNamesFromRows(null)).toThrow(/non-array/);
      expect(() => appliedNamesFromRows([{ id: "x" }])).toThrow(/malformed/);
    });

    it("lists filesystem migration directories that contain migration.sql", () => {
      const root = writeMigrationFixture(join(tempDir(), "migrations"), [
        "20260819120000_add_foo",
        "20260819120001_add_bar",
      ]);
      writeFileSync(join(root, "migration_lock.toml"), 'provider = "postgresql"\n');
      expect(listFilesystemMigrationNames(root)).toEqual([
        "20260819120000_add_foo",
        "20260819120001_add_bar",
      ]);
    });

    it("does not treat a directory without migration.sql as pending", () => {
      const root = writeMigrationFixture(join(tempDir(), "migrations"), [
        "20260819120000_add_foo",
      ]);
      mkdirSync(join(root, "20260819120001_empty"), { recursive: true });
      expect(listFilesystemMigrationNames(root)).toEqual([
        "20260819120000_add_foo",
      ]);
    });

    it("fails closed when an existing migration.sql cannot be read", () => {
      const root = writeMigrationFixture(join(tempDir(), "migrations"), [
        "20260819120000_add_foo",
      ]);
      const fsModule = {
        readdirSync,
        readFileSync: () => {
          const err = Object.assign(new Error("EACCES: permission denied"), {
            code: "EACCES",
          });
          throw err;
        },
      };
      expect(() => listFilesystemMigrationNames(root, fsModule)).toThrow(
        /cannot read .*migration\.sql/,
      );
    });
  });

  describe.each([COW_PATH, COW_PATH.replace("cow.yml", "cow-v2.yml")])("workflow wiring contract %s", (cowPath) => {
    const callerYml = readFileSync(CALLER_PATH, "utf8");
    const caller = load(callerYml) as WorkflowDoc;
    const cowYml = readFileSync(cowPath, "utf8");
    const cow = load(cowYml) as WorkflowDoc;

    function rehearsalJob(): WorkflowJob {
      const job = caller.jobs?.["neon-schema-rehearsal"];
      expect(job, "missing neon-schema-rehearsal job").toBeTruthy();
      return job!;
    }

    function cowJob(id: string): WorkflowJob {
      const job = cow.jobs?.[id];
      expect(job, `missing ${id} job`).toBeTruthy();
      return job!;
    }

    function stepByName(job: WorkflowJob, name: string): WorkflowStep {
      const step = job.steps?.find((entry) => entry.name === name);
      expect(step, `missing step: ${name}`).toBeTruthy();
      return step!;
    }

    function namedStepIndex(job: WorkflowJob, name: string): number {
      const index = (job.steps ?? []).findIndex((entry) => entry.name === name);
      expect(index, `missing step: ${name}`).toBeGreaterThan(-1);
      return index;
    }

    function needsList(job: WorkflowJob): string[] {
      const needs = job.needs;
      if (Array.isArray(needs)) return needs;
      if (typeof needs === "string") return [needs];
      return [];
    }

    it("captures before apply, rolls back after tests, deletes last with if: always()", () => {
      expect(Object.keys(cow.jobs ?? {})).toEqual([
        "provision",
        "apply",
        "rehearse",
        "verify",
        "cleanup",
      ]);
      expect(needsList(cowJob("apply"))).toEqual(["provision"]);
      expect(needsList(cowJob("rehearse"))).toEqual(["provision", "apply"]);
      expect(needsList(cowJob("verify"))).toEqual([
        "provision",
        "apply",
        "rehearse",
      ]);
      expect(needsList(cowJob("cleanup"))).toEqual([
        "provision",
        "apply",
        "rehearse",
        "verify",
      ]);

      const provision = cowJob("provision");
      const apply = cowJob("apply");
      const rehearse = cowJob("rehearse");
      const verify = cowJob("verify");
      expect(
        namedStepIndex(provision, "Capture pre-apply schema on rehearsal branch"),
      ).toBeGreaterThan(-1);
      const overlay = namedStepIndex(
        apply,
        "Overlay PR migration SQL as data",
      );
      const attestLedger = namedStepIndex(
        apply,
        "Attest pending PR migration ledger",
      );
      const overlayBlobs = namedStepIndex(
        apply,
        "Bind overlaid migration bytes to attested blob OIDs",
      );
      const trustedApply = namedStepIndex(
        apply,
        "Apply PR migrations with trusted prisma",
      );
      const ledgerApplied = namedStepIndex(
        apply,
        "Require pending migrations recorded applied",
      );
      const postCapture = namedStepIndex(
        apply,
        "Capture post-apply schema on rehearsal branch",
      );
      expect(overlay).toBeLessThan(attestLedger);
      expect(attestLedger).toBeLessThan(overlayBlobs);
      expect(overlayBlobs).toBeLessThan(trustedApply);
      expect(trustedApply).toBeLessThan(ledgerApplied);
      expect(ledgerApplied).toBeLessThan(postCapture);
      expect(
        namedStepIndex(rehearse, cowPath.endsWith("-v2.yml") ? "Run PR checks without runner credentials" : "Run unit tests against rehearsal branch"),
      ).toBeGreaterThan(-1);
      const liveMatch = namedStepIndex(
        verify,
        "Require live schema equals trusted post-apply capture",
      );
      const reassertLedger = namedStepIndex(
        verify,
        "Re-assert pending migration ledger",
      );
      const rollback = namedStepIndex(
        verify,
        "Roll back PR migrations and verify schema",
      );
      const restoreLedger = namedStepIndex(
        verify,
        "Restore migration ledger to baseline",
      );
      expect(liveMatch).toBeLessThan(reassertLedger);
      expect(reassertLedger).toBeLessThan(rollback);
      expect(rollback).toBeLessThan(restoreLedger);
      expect(
        namedStepIndex(cowJob("cleanup"), "Delete Neon rehearsal branch"),
      ).toBeGreaterThan(-1);

      const del = caller.jobs?.["neon-cow-delete"];
      expect(del, "missing neon-cow-delete job").toBeTruthy();
      expect(String(del?.if)).toMatch(/always\(\)/);
    });

    it("does not put NEON_API_KEY in job-level env or the new rollback steps", () => {
      // Job-level env is visible to every step, including any PR-injected
      // step. The key must stay step-scoped on the Neon API calls only.
      for (const [id, job] of Object.entries(caller.jobs ?? {})) {
        expect(
          Object.hasOwn(job.env ?? {}, "NEON_API_KEY"),
          `caller job ${id} must not put NEON_API_KEY in job-level env`,
        ).toBe(false);
      }
      for (const [id, job] of Object.entries(cow.jobs ?? {})) {
        expect(
          Object.hasOwn(job.env ?? {}, "NEON_API_KEY"),
          `cow job ${id} must not put NEON_API_KEY in job-level env`,
        ).toBe(false);
      }

      const capture = stepByName(
        cowJob("provision"),
        "Capture pre-apply schema on rehearsal branch",
      );
      const liveMatch = stepByName(
        cowJob("verify"),
        "Require live schema equals trusted post-apply capture",
      );
      const rollback = stepByName(
        cowJob("verify"),
        "Roll back PR migrations and verify schema",
      );
      const upload = stepByName(
        cowJob("verify"),
        "Upload rehearsal rollback evidence",
      );
      expect(Object.hasOwn(capture.env ?? {}, "NEON_API_KEY")).toBe(false);
      expect(Object.hasOwn(liveMatch.env ?? {}, "NEON_API_KEY")).toBe(false);
      expect(Object.hasOwn(rollback.env ?? {}, "NEON_API_KEY")).toBe(false);
      expect(Object.hasOwn(upload.env ?? {}, "NEON_API_KEY")).toBe(false);
      expect(String(upload.if)).toMatch(/always\(\)/);
      expect(capture.run).toMatch(/capture --dir /);
      expect(capture.run).toMatch(/assert-capture-nonempty --dir /);
      expect(liveMatch.run).toMatch(/assert-live-matches --dir /);
      expect(rollback.run).toMatch(/rollback --dir /);
      const attestLedger = stepByName(
        cowJob("apply"),
        "Attest pending PR migration ledger",
      );
      expect(attestLedger.run).toMatch(/attest-pending-ledger --dir /);
      expect(attestLedger.run).toMatch(
        /git diff --raw -z --no-renames --abbrev=40 HEAD\.\.refs\/pr-merge -- prisma\/migrations prisma\/schema\.prisma/,
      );
      expect(attestLedger.run).not.toMatch(
        /git diff --name-status/,
      );
      expect(attestLedger.run).toMatch(/trusted-diff\.raw/);
      expect(attestLedger.run).not.toMatch(/trusted-diff\.name-status/);
      expect(Object.hasOwn(attestLedger.env ?? {}, "NEON_API_KEY")).toBe(false);
      const overlayBlobStep = stepByName(
        cowJob("apply"),
        "Bind overlaid migration bytes to attested blob OIDs",
      );
      expect(overlayBlobStep.run).toMatch(/assert-overlay-blob-oids --dir /);
      expect(Object.hasOwn(overlayBlobStep.env ?? {}, "NEON_API_KEY")).toBe(
        false,
      );

      const keyNames = ["provision", "apply", "rehearse", "verify", "cleanup"]
        .flatMap((id) =>
          (cowJob(id).steps ?? [])
            .filter((step) => Object.hasOwn(step.env ?? {}, "NEON_API_KEY"))
            .map((step) => step.name),
        );
      expect(keyNames).toEqual([
        "Create Neon COW branch off the clean rehearsal baseline",
        "Delete Neon rehearsal branch",
      ]);
    });

    it("keeps npm ci --ignore-scripts and does not weaken existing rehearsal steps", () => {
      const applyRuns = (cowJob("apply").steps ?? [])
        .map((step) => step.run ?? "")
        .join("\n");
      const rehearseRuns = (cowJob("rehearse").steps ?? [])
        .map((step) => step.run ?? "")
        .join("\n");
      const verifyRuns = (cowJob("verify").steps ?? [])
        .map((step) => step.run ?? "")
        .join("\n");
      expect(applyRuns).toMatch(/npm ci --ignore-scripts/);
      expect(applyRuns).toMatch(/npx prisma migrate deploy/);
      expect(rehearseRuns).toMatch(/npm ci --ignore-scripts/);
      expect(rehearseRuns).toMatch(/npx vitest run --reporter=verbose/);
      expect(verifyRuns).toMatch(/npm ci --ignore-scripts/);
      expect(verifyRuns).not.toMatch(/^npm ci\s*$/m);
      const drift = stepByName(
        cowJob("rehearse"),
        cowPath.endsWith("-v2.yml") ? "Run PR checks without runner credentials" : "Apply migrations on rehearsal branch",
      );
      expect(drift.run).toMatch(/--from-config-datasource/);
      expect(drift.run).toMatch(/--to-schema prisma\/schema\.prisma/);
    });

    it("pins Neon create/delete to a SHA-pinned reusable workflow and step-scopes the key there", () => {
      const rehearsal = rehearsalJob();
      const del = caller.jobs?.["neon-cow-delete"];
      const pin = String(rehearsal.uses ?? "");
      expect(pin).toBe(
        "The-AIE/conference-os/.github/workflows/neon-rehearsal-cow-complete.yml@bd92e3231e94c6f738930e532053c948272fa66d",
      );
      expect(del?.uses).toBe(pin);

      const keyNames = ["provision", "cleanup"].flatMap((id) =>
        (cowJob(id).steps ?? [])
          .filter((step) => Object.hasOwn(step.env ?? {}, "NEON_API_KEY"))
          .map((step) => step.name),
      );
      expect(keyNames).toEqual([
        "Create Neon COW branch off the clean rehearsal baseline",
        "Delete Neon rehearsal branch",
      ]);
    });
  });
});

describe("residualIndexDropStatements (raw-SQL expression indexes)", () => {
  const pre = {
    indexes: [
      { tablename: "AffiliateOrganization", indexname: "AffiliateOrganization_pkey" },
    ],
  };

  it("drops live indexes missing from the pre-apply capture", () => {
    const live = {
      indexes: [
        { tablename: "AffiliateOrganization", indexname: "AffiliateOrganization_pkey", backs_constraint: true },
        { tablename: "AffiliateOrganization", indexname: "AffiliateOrganization_contactEmail_lower_idx", backs_constraint: false },
      ],
    };
    expect(residualIndexDropStatements(pre, live)).toEqual([
      {
        tablename: "AffiliateOrganization",
        indexname: "AffiliateOrganization_contactEmail_lower_idx",
        sql: 'DROP INDEX IF EXISTS "public"."AffiliateOrganization_contactEmail_lower_idx"',
      },
    ]);
  });

  it("leaves constraint-backed indexes and _prisma_migrations alone", () => {
    const live = {
      indexes: [
        { tablename: "AffiliateOrganization", indexname: "AffiliateOrganization_eventId_name_key", backs_constraint: true },
        { tablename: "_prisma_migrations", indexname: "_prisma_migrations_extra_idx", backs_constraint: false },
      ],
    };
    expect(residualIndexDropStatements(pre, live)).toEqual([]);
  });

  it("quotes identifiers safely", () => {
    const live = { indexes: [{ tablename: "T", indexname: 'we"ird', backs_constraint: false }] };
    expect(residualIndexDropStatements(pre, live)[0].sql).toBe('DROP INDEX IF EXISTS "public"."we""ird"');
  });

  it("returns nothing when the catalogs already agree", () => {
    expect(residualIndexDropStatements(pre, pre)).toEqual([]);
  });
});

describe("runRollback residual raw-SQL index cleanup", () => {
  const EXPR = {
    tablename: "AffiliateOrganization",
    indexname: "AffiliateOrganization_contactEmail_lower_idx",
    indexdef:
      'CREATE INDEX "AffiliateOrganization_contactEmail_lower_idx" ON public."AffiliateOrganization" USING btree (lower("contactEmail"))',
    backs_constraint: false,
  };

  function setup(appliedAfter: Record<string, unknown>[]) {
    const dir = tempDir();
    writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
    writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
    writeFileSync(join(dir, "applied-migrations.json"), JSON.stringify([]));
    writeFileSync(
      join(dir, "pending-migrations.json"),
      JSON.stringify(appliedAfter.length ? ["20261126200000_dsar_lower_email_indexes"] : []),
    );
    writeFileSync(join(dir, "pre-apply-catalog.json"), JSON.stringify(EMPTY_CATALOG));
    return dir;
  }

  function statefulQuery(appliedRows: Record<string, unknown>[]) {
    let indexes: Record<string, unknown>[] = [EXPR];
    const drops: string[] = [];
    const query = async (sql: string) => {
      const text = String(sql);
      if (/^\s*DROP INDEX IF EXISTS/i.test(text)) {
        drops.push(text);
        indexes = [];
        return { rows: [] };
      }
      if (/information_schema\.tables/i.test(text) && /_prisma_migrations/i.test(text)) {
        return { rows: [{ "?column?": 1 }] };
      }
      if (/FROM\s+"_prisma_migrations"/i.test(text) && /migration_name/i.test(text)) {
        return { rows: appliedRows };
      }
      if (/pg_indexes/i.test(text)) return { rows: indexes };
      return { rows: [] };
    };
    return { query, drops };
  }

  const emptyDiffPrisma = (args: string[]) => {
    if (args[0] === "migrate" && args.includes("--to-schema")) {
      return { stdout: "-- This is an empty migration.\n", stderr: "", status: 0 };
    }
    if (args[0] === "migrate" && args.includes("--from-empty")) {
      return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
    }
    throw new Error("unexpected prisma " + args.join(" "));
  };

  it("drops a residual expression index and PASSES when the reverse-diff is empty", async () => {
    const rows = [prismaMigrationRow("20261126200000_dsar_lower_email_indexes", 0)];
    const dir = setup(rows);
    const fake = statefulQuery(rows);
    const logs: string[] = [];
    const out = await runRollback({
      dir,
      runPrisma: emptyDiffPrisma,
      query: fake.query,
      env: { DATABASE_URL: "postgresql://u:p@localhost:5432/proof" },
      log: (line: string) => logs.push(String(line)),
    });
    expect(fake.drops).toEqual([
      'DROP INDEX IF EXISTS "public"."AffiliateOrganization_contactEmail_lower_idx"',
    ]);
    expect(out.result).toBe("PASS");
    expect(logs.join("\n")).toContain(
      'NEON_REHEARSAL_ROLLBACK_RESIDUAL_INDEX_DROPPED="AffiliateOrganization.AffiliateOrganization_contactEmail_lower_idx"',
    );
  });

  it("does not drop residual indexes when this PR applied no migrations", async () => {
    const dir = setup([]);
    const fake = statefulQuery([]);
    await runRollback({
      dir,
      runPrisma: emptyDiffPrisma,
      query: fake.query,
      env: { DATABASE_URL: "postgresql://u:p@localhost:5432/proof" },
      log: () => {},
    }).catch(() => undefined);
    expect(fake.drops).toEqual([]);
  });
});
