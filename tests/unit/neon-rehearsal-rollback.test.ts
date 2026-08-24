/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";
import {
  appliedNamesFromRows,
  assertPrismaSchema,
  captureCatalog,
  diffCatalogs,
  diffSchemaSql,
  formatEvidence,
  isEmptyRollbackScript,
  listFilesystemMigrationNames,
  main,
  newlyAppliedMigrationNames,
  normalizeSchemaSql,
  parseArgs,
  parsePendingMigrations,
  runCapture,
  runRollback,
  safeErrorText,
  sanitizeRollbackSql,
  sslForUrl,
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
    if (
      /FROM\s+"_prisma_migrations"/i.test(text) &&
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
        help: false,
      });
      expect(parseArgs(["rollback", "--dir", "/tmp/x"]).dir).toBe("/tmp/x");
    });

    it("rejects unknown flags", () => {
      expect(() => parseArgs(["capture", "--neon-api-key", "secret"])).toThrow(
        /Unknown argument/,
      );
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

  describe("safeErrorText / sslForUrl / assertPrismaSchema", () => {
    it("redacts connection strings and password fragments", () => {
      const cleaned = safeErrorText(
        "fail postgresql://u:s3cret@ep-x.neon.tech/neondb password=s3cret more",
        "postgresql://u:s3cret@ep-x.neon.tech/neondb",
      );
      expect(cleaned).not.toMatch(/s3cret/);
      expect(cleaned).toMatch(/redacted/i);
    });

    it("disables SSL on localhost and requires it otherwise", () => {
      expect(sslForUrl("postgresql://u:p@localhost:5432/db")).toBe(false);
      expect(sslForUrl("postgresql://u:p@ep-x.neon.tech/db")).toEqual({
        rejectUnauthorized: false,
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
      expect(calls[0]).toEqual(["db", "pull", "--print"]);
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
        query: rehearsalQuery({ exists: true, appliedRows: beforeRows }),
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
        query: rehearsalQuery({ exists: true, appliedRows: afterRows }),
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

  describe("workflow wiring contract", () => {
    const callerYml = readFileSync(CALLER_PATH, "utf8");
    const caller = load(callerYml) as WorkflowDoc;
    const cowYml = readFileSync(COW_PATH, "utf8");
    const cow = load(cowYml) as WorkflowDoc;

    function rehearsalJob(): WorkflowJob {
      const job = caller.jobs?.["neon-schema-rehearsal"];
      expect(job, "missing neon-schema-rehearsal job").toBeTruthy();
      return job!;
    }

    function cowJob(): WorkflowJob {
      const job = cow.jobs?.["neon-cow"];
      expect(job, "missing neon-cow job").toBeTruthy();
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

    it("captures before apply, rolls back after tests, deletes last with if: always()", () => {
      const job = cowJob();
      const capture = namedStepIndex(
        job,
        "Capture pre-apply schema on rehearsal branch",
      );
      const apply = namedStepIndex(job, "Apply migrations on rehearsal branch");
      const tests = namedStepIndex(
        job,
        "Run unit tests against rehearsal branch",
      );
      const rollback = namedStepIndex(
        job,
        "Roll back PR migrations and verify schema",
      );
      const delStep = namedStepIndex(job, "Delete Neon rehearsal branch");
      expect(capture).toBeLessThan(apply);
      expect(apply).toBeLessThan(tests);
      expect(tests).toBeLessThan(rollback);
      expect(rollback).toBeLessThan(delStep);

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

      const job = cowJob();
      const capture = stepByName(
        job,
        "Capture pre-apply schema on rehearsal branch",
      );
      const rollback = stepByName(
        job,
        "Roll back PR migrations and verify schema",
      );
      const upload = stepByName(job, "Upload rehearsal rollback evidence");
      expect(Object.hasOwn(capture.env ?? {}, "NEON_API_KEY")).toBe(false);
      expect(Object.hasOwn(rollback.env ?? {}, "NEON_API_KEY")).toBe(false);
      expect(Object.hasOwn(upload.env ?? {}, "NEON_API_KEY")).toBe(false);
      expect(String(upload.if)).toMatch(/always\(\)/);
      expect(capture.run).toMatch(
        /node scripts\/neon-rehearsal-rollback\.mjs capture --dir "\$\{\{ runner\.temp \}\}\/rehearsal-rollback"/,
      );
      expect(rollback.run).toMatch(
        /node scripts\/neon-rehearsal-rollback\.mjs rollback --dir "\$\{\{ runner\.temp \}\}\/rehearsal-rollback"/,
      );

      const stepsWithKey = (job.steps ?? []).filter((step) =>
        Object.hasOwn(step.env ?? {}, "NEON_API_KEY"),
      );
      expect(stepsWithKey.map((step) => step.name)).toEqual([
        "Create Neon COW branch off the clean rehearsal baseline",
        "Delete Neon rehearsal branch",
      ]);
    });

    it("keeps npm ci --ignore-scripts and does not weaken existing rehearsal steps", () => {
      const job = cowJob();
      const runs = (job.steps ?? []).map((step) => step.run ?? "").join("\n");
      expect(runs).toMatch(/npm ci --ignore-scripts/);
      expect(runs).toMatch(/npx prisma migrate deploy/);
      expect(runs).toMatch(/npx vitest run --reporter=verbose/);
      const apply = stepByName(job, "Apply migrations on rehearsal branch");
      expect(apply.run).toMatch(/--from-config-datasource/);
      expect(apply.run).toMatch(/--to-schema prisma\/schema\.prisma/);
    });

    it("pins Neon create/delete to a SHA-pinned reusable workflow and step-scopes the key there", () => {
      const rehearsal = rehearsalJob();
      const del = caller.jobs?.["neon-cow-delete"];
      const pin = String(rehearsal.uses ?? "");
      expect(pin).toMatch(
        /^The-AIE\/conference-os\/\.github\/workflows\/neon-rehearsal-cow\.yml@[0-9a-f]{40}$/,
      );
      expect(del?.uses).toBe(pin);

      const cowSteps = cowJob();
      const stepsWithKey = (cowSteps.steps ?? []).filter((step) =>
        Object.hasOwn(step.env ?? {}, "NEON_API_KEY"),
      );
      expect(stepsWithKey.map((step) => step.name)).toEqual([
        "Create Neon COW branch off the clean rehearsal baseline",
        "Delete Neon rehearsal branch",
      ]);
    });
  });
});
