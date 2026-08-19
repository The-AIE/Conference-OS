/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertPrismaSchema,
  diffCatalogs,
  diffSchemaSql,
  formatEvidence,
  isEmptyRollbackScript,
  normalizeSchemaSql,
  parseArgs,
  parsePendingMigrations,
  runCapture,
  runRollback,
  safeErrorText,
  sanitizeRollbackSql,
  sslForUrl,
} from "../../scripts/neon-rehearsal-rollback.mjs";

const WORKFLOW_PATH = resolve(
  process.cwd(),
  ".github/workflows/schema-migration-guard.yml",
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
      const calls: string[][] = [];
      const runPrisma = (args: string[]) => {
        calls.push(args);
        if (args[0] === "db" && args[1] === "pull") {
          return { stdout: PRE_APPLY_PRISMA, stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args[1] === "diff") {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args[1] === "status") {
          return {
            stdout:
              "Following migration have not yet been applied:\n\n20260819120000_add_foo\n",
            stderr: "",
            status: 0,
          };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      const catalog = {
        columns: [{ table_name: "rehearsal_proof", column_name: "doomed" }],
        indexes: [],
        enums: [],
        functions: [],
      };
      // First query: `_prisma_migrations` existence. Next four: catalog.
      let q = 0;
      const querySeq = async () => {
        q += 1;
        if (q === 1) return { rows: [{ exists: 1 }] };
        if (q === 2) return { rows: catalog.columns };
        return { rows: [] };
      };
      await runCapture({ dir, runPrisma, query: querySeq, env, log: () => {} });
      expect(readFileSync(join(dir, "pre-apply.prisma"), "utf8")).toBe(
        PRE_APPLY_PRISMA,
      );
      expect(readFileSync(join(dir, "pre-apply-schema.sql"), "utf8")).toBe(
        PRE_APPLY_SQL,
      );
      expect(JSON.parse(readFileSync(join(dir, "pending-migrations.json"), "utf8"))).toEqual(
        ["20260819120000_add_foo"],
      );
      expect(calls[0]).toEqual(["db", "pull", "--print"]);
      expect(q).toBe(5);
    });

    it("records no pending migrations when _prisma_migrations is absent", async () => {
      const dir = tempDir();
      const runPrisma = (args: string[]) => {
        if (args[0] === "db" && args[1] === "pull") {
          return { stdout: PRE_APPLY_PRISMA, stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args[1] === "diff") {
          return { stdout: PRE_APPLY_SQL, stderr: "", status: 0 };
        }
        if (args[0] === "migrate" && args[1] === "status") {
          return {
            stdout:
              "Following migration have not yet been applied:\n\n20260819120000_add_foo\n",
            stderr: "",
            status: 0,
          };
        }
        throw new Error(`unexpected prisma ${args.join(" ")}`);
      };
      const query = async () => ({ rows: [] });
      await runCapture({ dir, runPrisma, query, env, log: () => {} });
      expect(
        JSON.parse(readFileSync(join(dir, "pending-migrations.json"), "utf8")),
      ).toEqual([]);
    });

    it("rollback PASSES when the post-rollback dump matches pre-apply (additive round-trip)", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
      writeFileSync(
        join(dir, "pending-migrations.json"),
        JSON.stringify(["20260819120000_add_keep_me"]),
      );
      writeFileSync(
        join(dir, "pre-apply-catalog.json"),
        JSON.stringify({ columns: [], indexes: [], enums: [], functions: [] }),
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
      const query = async () => ({ rows: [] });
      const out = await runRollback({
        dir,
        runPrisma,
        query,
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
      expect(executed).toHaveLength(1);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=PASS$/m);
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_COUNT=1$/m);
    });

    it("rollback FAILS when a DROP COLUMN cannot round-trip (non-vacuity)", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "pre-apply.prisma"), PRE_APPLY_PRISMA);
      writeFileSync(join(dir, "pre-apply-schema.sql"), PRE_APPLY_SQL);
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
      const query = async () => ({
        rows: [{ column_name: "keep_me", ordinal_position: 2 }],
      });

      await expect(
        runRollback({ dir, runPrisma, query, env, log: () => {} }),
      ).rejects.toThrow(/does not match pre-apply/);
      const evidence = readFileSync(join(dir, "evidence.txt"), "utf8");
      expect(evidence).toMatch(/^NEON_REHEARSAL_ROLLBACK_RESULT=FAIL$/m);
      expect(evidence).toMatch(/doomed/);
    });
  });

  describe("workflow wiring contract", () => {
    const yml = readFileSync(WORKFLOW_PATH, "utf8");

    function rehearsalJob(source: string): string {
      const start = source.indexOf("  neon-schema-rehearsal:");
      expect(start).toBeGreaterThan(-1);
      return source.slice(start);
    }

    function stepByName(job: string, name: string): string {
      const start = job.indexOf(`- name: ${name}`);
      expect(start).toBeGreaterThan(-1);
      const rest = job.slice(start);
      const next = rest.search(/\n      - /);
      return next === -1 ? rest : rest.slice(0, next);
    }

    it("captures before apply, rolls back after tests, deletes last with if: always()", () => {
      const job = rehearsalJob(yml);
      const capture = job.indexOf("Capture pre-apply schema on rehearsal branch");
      const apply = job.indexOf("Apply migrations on rehearsal branch");
      const tests = job.indexOf("Run unit tests against rehearsal branch");
      const rollback = job.indexOf(
        "Roll back PR migrations and verify schema",
      );
      const del = job.indexOf("Delete Neon rehearsal branch");
      expect(capture).toBeGreaterThan(-1);
      expect(capture).toBeLessThan(apply);
      expect(apply).toBeLessThan(tests);
      expect(tests).toBeLessThan(rollback);
      expect(rollback).toBeLessThan(del);

      const deleteStep = stepByName(job, "Delete Neon rehearsal branch");
      expect(deleteStep).toMatch(/if:\s*always\(\)/);
    });

    it("does not put NEON_API_KEY in job-level env or the new rollback steps", () => {
      const job = rehearsalJob(yml);
      const envBlock = job.match(/\n    env:\n([\s\S]*?)\n    steps:/);
      expect(envBlock).not.toBeNull();
      expect(envBlock![1]).not.toMatch(/NEON_API_KEY/);

      const capture = stepByName(job, "Capture pre-apply schema on rehearsal branch");
      const rollback = stepByName(
        job,
        "Roll back PR migrations and verify schema",
      );
      const upload = stepByName(job, "Upload rehearsal rollback evidence");
      expect(capture).not.toMatch(/NEON_API_KEY/);
      expect(rollback).not.toMatch(/NEON_API_KEY/);
      expect(upload).not.toMatch(/NEON_API_KEY/);
      expect(upload).toMatch(/if:\s*always\(\)/);
      expect(capture).toMatch(
        /node scripts\/neon-rehearsal-rollback\.mjs capture --dir "\$\{\{ runner\.temp \}\}\/rehearsal-rollback"/,
      );
      expect(rollback).toMatch(
        /node scripts\/neon-rehearsal-rollback\.mjs rollback --dir "\$\{\{ runner\.temp \}\}\/rehearsal-rollback"/,
      );
    });

    it("keeps npm ci --ignore-scripts and does not weaken existing rehearsal steps", () => {
      const job = rehearsalJob(yml);
      expect(job).toMatch(/npm ci --ignore-scripts/);
      expect(job).toMatch(/npx prisma migrate deploy/);
      expect(job).toMatch(/npx vitest run --reporter=verbose/);
      const apply = stepByName(job, "Apply migrations on rehearsal branch");
      expect(apply).toMatch(/--from-config-datasource/);
      expect(apply).toMatch(/--to-schema prisma\/schema\.prisma/);
    });
  });
});
