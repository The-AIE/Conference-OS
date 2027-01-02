/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Real-Postgres regression for full-row `_prisma_migrations` restore.
 * The previous helper deleted by migration name and compared only completed
 * names, so a rolled-back historical attempt at the pending name disappeared
 * and several corrupted ledgers still certified as restored.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { expect, it } from "vitest";
import {
  LEDGER_BASELINE_APPLIED_FILE,
  runAssertLedgerApplied,
  runAttestPendingLedger,
  runRestoreLedger,
} from "../../scripts/neon-rehearsal-rollback.mjs";
import { describeWithPostgres } from "../helpers/postgres-harness";

const FIRST = "20261219120000_fixture_base";
const NEXT = "20261224202400_probe_additive";
const OLD = "20261220150000_prior_retry";
const SQL = 'ALTER TABLE "Fixture" ADD COLUMN "newField" TEXT;\n';
const CHECKSUM = createHash("sha256").update(SQL).digest("hex");
const PRE_APPLY_PRISMA = "model Fixture { id String @id }\n";

type Case = {
  name: string;
  expected: boolean;
  applyExpected?: boolean;
  restoreError?: RegExp;
  sameHistory?: boolean;
  clean?: boolean;
  mutateCapture?: (dir: string) => void;
  mutate?: (query: (sql: string, args?: unknown[]) => Promise<{ rows: unknown[] }>) => Promise<void>;
};

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

describeWithPostgres("neon rehearsal restore-ledger full-row", (getDb) => {
  it("preserves historical identities and refuses corrupted ledgers", async () => {
    const db = getDb();
    const client = new pg.Client({ connectionString: db.databaseUrl });
    await client.connect();
    const query = (sql: string, args?: unknown[]) => client.query(sql, args);
    const repo = mkdtempSync(join(tmpdir(), "cos-ledger-restore-"));
    try {
      mkdirSync(join(repo, "prisma", "migrations", NEXT), { recursive: true });
      const migrationPath = join(repo, "prisma", "migrations", NEXT, "migration.sql");
      writeFileSync(migrationPath, SQL);
      execFileSync("git", ["init"], { cwd: repo, stdio: "ignore" });
      const oid = execFileSync("git", ["hash-object", "-w", "--", migrationPath], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      const rawDiff = `:000000 100644 ${"0".repeat(40)} ${oid} A\0prisma/migrations/${NEXT}/migration.sql\0`;

      const snapshot = async () =>
        (
          await query(
            `SELECT id, migration_name, checksum,
                    started_at::text AS started_at,
                    finished_at::text AS finished_at,
                    rolled_back_at::text AS rolled_back_at,
                    applied_steps_count, logs
             FROM public."_prisma_migrations"
             ORDER BY id COLLATE "C"`,
          )
        ).rows;

      const insertRow = async (
        n: number,
        name: string,
        opts: {
          completed?: boolean;
          checksum?: string;
          rolledBack?: boolean;
          logs?: string | null;
        } = {},
      ) => {
        const completed = opts.completed ?? true;
        await query(
          `INSERT INTO public."_prisma_migrations"
             (id, checksum, migration_name, started_at, finished_at, rolled_back_at, applied_steps_count, logs)
           VALUES ($1, $2, $3,
             '2026-12-25T00:00:00Z'::timestamptz + ($4::int * interval '1 minute'),
             CASE WHEN $5 THEN '2026-12-25T00:01:00Z'::timestamptz + ($4::int * interval '1 minute') END,
             CASE WHEN $6 THEN '2026-12-25T00:02:00Z'::timestamptz + ($4::int * interval '1 minute') END,
             CASE WHEN $5 THEN 1 ELSE 0 END,
             $7)`,
          [
            id(n),
            opts.checksum ?? CHECKSUM,
            name,
            n,
            completed,
            opts.rolledBack ?? false,
            opts.logs ?? null,
          ],
        );
      };

      const cases: Case[] = [
        { name: "clean control", expected: true, clean: true },
        {
          name: "rolled-back attempt for same pending migration",
          expected: true,
          sameHistory: true,
        },
        { name: "unrelated rolled-back history preserved", expected: true },
        {
          name: "prior completed checksum changed",
          expected: false,
          mutate: (q) =>
            q(`UPDATE public."_prisma_migrations" SET checksum = $1 WHERE id = $2`, [
              "a".repeat(64),
              id(1),
            ]).then(() => undefined),
        },
        {
          name: "old unrelated history deleted",
          expected: false,
          mutate: (q) =>
            q(`DELETE FROM public."_prisma_migrations" WHERE id = $1`, [id(2)]).then(
              () => undefined,
            ),
        },
        {
          name: "duplicate successful pending rows",
          expected: false,
          mutate: () => insertRow(11, NEXT),
        },
        {
          name: "new row checksum not attested SQL",
          expected: false,
          mutate: (q) =>
            q(`UPDATE public."_prisma_migrations" SET checksum = $1 WHERE id = $2`, [
              "b".repeat(64),
              id(10),
            ]).then(() => undefined),
        },
        {
          name: "unattested rolled-back row added",
          expected: false,
          mutate: () =>
            insertRow(12, "20261225150000_unattested", {
              completed: false,
              rolledBack: true,
            }),
        },
        {
          name: "post-delete fingerprint drift rolls back deletion and trigger write",
          expected: false,
          applyExpected: true,
          restoreError: /preexisting ledger row removed or changed/,
          mutate: async (q) => {
            await q(`
              CREATE FUNCTION pg_temp.mutate_ledger_baseline_after_delete()
              RETURNS trigger LANGUAGE plpgsql AS $$
              BEGIN
                UPDATE public."_prisma_migrations"
                SET logs = 'synthetic trigger mutation'
                WHERE id = '${id(1)}';
                RETURN OLD;
              END;
              $$
            `);
            await q(`
              CREATE TRIGGER mutate_ledger_baseline_after_delete
              AFTER DELETE ON public."_prisma_migrations"
              FOR EACH ROW WHEN (OLD.id = '${id(10)}')
              EXECUTE FUNCTION pg_temp.mutate_ledger_baseline_after_delete()
            `);
          },
        },
        {
          name: "inconsistent captured applied-name set",
          expected: false,
          mutateCapture: (dir) =>
            writeFileSync(join(dir, LEDGER_BASELINE_APPLIED_FILE), "[]\n"),
        },
      ];

      let passed = 0;
      for (const testCase of cases) {
        const dir = mkdtempSync(join(tmpdir(), "cos-ledger-case-"));
        await query(`DROP TABLE IF EXISTS public."_prisma_migrations"`);
        await query(`
          CREATE TABLE public."_prisma_migrations" (
            id varchar(36) PRIMARY KEY,
            checksum varchar(64) NOT NULL,
            finished_at timestamptz,
            migration_name varchar(255) NOT NULL,
            logs text,
            rolled_back_at timestamptz,
            started_at timestamptz NOT NULL DEFAULT now(),
            applied_steps_count integer NOT NULL DEFAULT 0
          )
        `);
        try {
          await insertRow(1, FIRST);
          if (!testCase.clean) {
            await insertRow(2, OLD, {
              completed: false,
              rolledBack: true,
              logs: "synthetic failed attempt",
            });
          }
          if (testCase.sameHistory) {
            await insertRow(3, NEXT, {
              completed: false,
              rolledBack: true,
              logs: "synthetic prior failed attempt",
            });
          }
          const baseline = await snapshot();
          writeFileSync(join(dir, "baseline-schema.prisma"), PRE_APPLY_PRISMA);
          writeFileSync(join(dir, "pr-schema.prisma"), PRE_APPLY_PRISMA);
          const env = { DATABASE_URL: db.databaseUrl };
          const args = {
            dir,
            query: (sql: string) => query(sql),
            env,
            log: () => {},
            gitRawDiff: rawDiff,
            cwd: repo,
          };
          const attest = await runAttestPendingLedger(args);
          expect(attest.pending).toEqual([NEXT]);
          const persisted = JSON.stringify(attest.baselineSnapshot);
          expect(persisted).not.toMatch(/synthetic failed attempt/);
          expect(persisted).not.toMatch(/synthetic prior failed attempt/);
          await insertRow(10, NEXT);
          if (testCase.mutate) await testCase.mutate(query);
          testCase.mutateCapture?.(dir);
          const preRestore = await snapshot();

          // Exercise both commands independently, even when the first refuses.
          let appliedSucceeded = false;
          try {
            await runAssertLedgerApplied(args);
            appliedSucceeded = true;
          } catch {
            appliedSucceeded = false;
          }
          expect(await snapshot()).toEqual(preRestore);
          let restoredSucceeded = false;
          let restoreFailure: unknown;
          try {
            await runRestoreLedger(args);
            restoredSucceeded = true;
          } catch (error) {
            restoreFailure = error;
          }
          if (testCase.restoreError) {
            expect(restoreFailure).toBeInstanceOf(Error);
            expect((restoreFailure as Error).message).toMatch(testCase.restoreError);
          }
          const after = await snapshot();
          expect({
            name: testCase.name,
            appliedSucceeded,
            restoredSucceeded,
            preserved: JSON.stringify(after) === JSON.stringify(
              testCase.expected ? baseline : preRestore
            ),
          }).toEqual({
            name: testCase.name,
            appliedSucceeded: testCase.applyExpected ?? testCase.expected,
            restoredSucceeded: testCase.expected,
            preserved: true,
          });
          if (testCase.sameHistory) {
            expect(after.some((row) => (row as { id: string }).id === id(3))).toBe(true);
          }
          passed += 1;
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
      expect(passed).toBe(cases.length);

      await query(`DROP TABLE IF EXISTS public."_prisma_migrations"`);
      await query(`CREATE SCHEMA IF NOT EXISTS ledger_private`);
      await query(`
        CREATE TABLE ledger_private."_prisma_migrations" (
          id varchar(36) PRIMARY KEY,
          checksum varchar(64) NOT NULL,
          finished_at timestamptz,
          migration_name varchar(255) NOT NULL,
          logs text,
          rolled_back_at timestamptz,
          started_at timestamptz NOT NULL DEFAULT now(),
          applied_steps_count integer NOT NULL DEFAULT 0
        )
      `);
      const refuseDir = mkdtempSync(join(tmpdir(), "cos-ledger-schema-"));
      try {
        writeFileSync(join(refuseDir, "baseline-schema.prisma"), PRE_APPLY_PRISMA);
        writeFileSync(join(refuseDir, "pr-schema.prisma"), PRE_APPLY_PRISMA);
        await expect(
          runAttestPendingLedger({
            dir: refuseDir,
            query: (sql: string) => query(sql),
            env: { DATABASE_URL: db.databaseUrl },
            log: () => {},
            gitRawDiff: rawDiff,
            cwd: repo,
          }),
        ).rejects.toThrow(/missing from schema public|table is missing/);
      } finally {
        rmSync(refuseDir, { recursive: true, force: true });
        await query(`DROP TABLE IF EXISTS ledger_private."_prisma_migrations"`);
        await query(`DROP SCHEMA IF EXISTS ledger_private`);
      }
    } finally {
      await client.end();
      rmSync(repo, { recursive: true, force: true });
    }
  }, 120_000);
});
