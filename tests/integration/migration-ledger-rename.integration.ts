/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * A database created before the volunteer directory rename recorded the old
 * migration names for SQL that is byte-identical to the renamed files. This
 * test applies the current SQL via the harness, then rewrites those two
 * ledger rows to the old names (the same state as inserting those rows after
 * the SQL was applied). The preflight must rename them back, and
 * `prisma migrate deploy` must then succeed with nothing pending.
 */
import { execFile, type ExecFileException } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { describeWithPostgres, type ThrowawayPostgres } from "../helpers/postgres-harness";
import {
  RENAMES,
  connectAndApplyLedgerRenames,
} from "../../scripts/migration-ledger-renames.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PRISMA_BIN = join(REPO_ROOT, "node_modules", ".bin", "prisma");

const PAIRS = [
  {
    from: "20261114213200_volunteer_interest_program",
    to: "20261105193300_volunteer_interest_program",
  },
  {
    from: "20261114213300_volunteer_same_event_constraints",
    to: "20261105200345_volunteer_same_event_constraints",
  },
] as const;

const RUNTIME_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LANGUAGE",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_RUNTIME_DIR",
  "LD_LIBRARY_PATH",
  "DYLD_LIBRARY_PATH",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NPM_CONFIG_CACHE",
  "npm_config_cache",
  "NPM_CONFIG_PREFIX",
  "npm_config_prefix",
  "CI",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
] as const;

type LedgerRow = {
  id: string;
  checksum: string;
  migration_name: string;
  logs: string | null;
  rolled_back_at: Date | null;
  started_at: Date;
  finished_at: Date | null;
  applied_steps_count: number | bigint;
};

type FrozenRow = {
  id: string;
  checksum: string;
  migration_name: string;
  logs: string | null;
  rolled_back_at: string | null;
  started_at: string;
  finished_at: string | null;
  applied_steps_count: number;
};

type CommandResult = {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

function stamp(value: Date | string | null): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}

function freeze(row: LedgerRow): FrozenRow {
  return {
    id: row.id,
    checksum: row.checksum,
    migration_name: row.migration_name,
    logs: row.logs,
    rolled_back_at: stamp(row.rolled_back_at),
    started_at: stamp(row.started_at) ?? "",
    finished_at: stamp(row.finished_at),
    applied_steps_count: Number(row.applied_steps_count),
  };
}

function childEnv(databaseUrl: string, dotenvPath: string): NodeJS.ProcessEnv {
  const env: Record<string, string> = {};
  for (const key of RUNTIME_ENV_KEYS) {
    const value = process.env[key];
    if (typeof value === "string") env[key] = value;
  }
  env.DATABASE_URL = databaseUrl;
  env.DOTENV_CONFIG_PATH = dotenvPath;
  env.DOTENV_CONFIG_OVERRIDE = "false";
  return env as unknown as NodeJS.ProcessEnv;
}

function runCommand(
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    execFile(
      PRISMA_BIN,
      args,
      { cwd: REPO_ROOT, env, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout, stderr, timedOut: false });
          return;
        }
        const coded = error as ExecFileException;
        if (typeof coded.code === "number") {
          resolve({ code: coded.code, stdout, stderr, timedOut: false });
          return;
        }
        if (coded.signal === "SIGTERM" || coded.killed) {
          resolve({ code: 1, stdout, stderr, timedOut: true });
          return;
        }
        reject(error);
      },
    );
  });
}

async function readLedger(db: ThrowawayPostgres): Promise<FrozenRow[]> {
  const rows = await db.client.$queryRaw<LedgerRow[]>`
    SELECT id, checksum, migration_name, logs, rolled_back_at, started_at, finished_at, applied_steps_count
    FROM "_prisma_migrations"
  `;
  return rows.map(freeze).sort((left, right) => left.id.localeCompare(right.id));
}

describeWithPostgres("migration ledger rename preflight (#384)", (getDb) => {
  it(
    "renames old volunteer ledger rows, then prisma migrate deploy has zero pending",
    async () => {
      expect(RENAMES).toEqual(PAIRS);
      const db = getDb();
      const before = await readLedger(db);
      const namesBefore = new Set(before.map((row) => row.migration_name));
      for (const pair of PAIRS) {
        expect(namesBefore.has(pair.to), pair.to).toBe(true);
        expect(namesBefore.has(pair.from), pair.from).toBe(false);
      }

      for (const pair of PAIRS) {
        const updated = await db.client.$executeRaw`
          UPDATE "_prisma_migrations"
          SET migration_name = ${pair.from}
          WHERE migration_name = ${pair.to}
        `;
        expect(updated).toBe(1);
      }

      const broken = await readLedger(db);
      const brokenNames = new Set(broken.map((row) => row.migration_name));
      for (const pair of PAIRS) {
        expect(brokenNames.has(pair.from)).toBe(true);
        expect(brokenNames.has(pair.to)).toBe(false);
        const renamed = broken.find((row) => row.migration_name === pair.from);
        const original = before.find((row) => row.migration_name === pair.to);
        expect(renamed?.checksum).toBe(original?.checksum);
        expect(renamed?.id).toBe(original?.id);
      }

      const dotenvDir = await mkdtemp(join(tmpdir(), "cos-ledger-rename-"));
      const dotenvPath = join(dotenvDir, "empty.env");
      await writeFile(dotenvPath, "", "utf8");
      const env = childEnv(db.databaseUrl, dotenvPath);
      try {
        const pending = await runCommand(["migrate", "status"], env, 120_000);
        const pendingOutput = `${pending.stdout}\n${pending.stderr}`;
        expect(pending.timedOut, pendingOutput).toBe(false);
        expect(pending.code, pendingOutput).not.toBe(0);
        expect(pendingOutput).not.toMatch(/Database schema is up to date/);
        for (const pair of PAIRS) {
          expect(pendingOutput).toContain(pair.to);
        }

        const lines: string[] = [];
        const renamed = await connectAndApplyLedgerRenames(db.databaseUrl, {
          log: (entry: string) => {
            lines.push(entry);
          },
        });
        expect(renamed).toEqual(PAIRS);
        expect(lines).toEqual(
          PAIRS.map(
            (pair) =>
              `[schema] Renamed _prisma_migrations migration_name from ${pair.from} to ${pair.to}.`,
          ),
        );

        const restored = await readLedger(db);
        expect(restored).toEqual(before);

        const deployed = await runCommand(["migrate", "deploy"], env, 180_000);
        const deployedOutput = `${deployed.stdout}\n${deployed.stderr}`;
        expect(deployed.timedOut, deployedOutput).toBe(false);
        expect(deployed.code, deployedOutput).toBe(0);
        expect(deployedOutput).toMatch(/No pending migrations to apply/);

        const status = await runCommand(["migrate", "status"], env, 120_000);
        const statusOutput = `${status.stdout}\n${status.stderr}`;
        expect(status.timedOut, statusOutput).toBe(false);
        expect(status.code, statusOutput).toBe(0);
        expect(statusOutput).toMatch(/Database schema is up to date/);

        const after = await readLedger(db);
        expect(after).toEqual(before);
        const afterNames = new Set(after.map((row) => row.migration_name));
        for (const pair of PAIRS) {
          expect(afterNames.has(pair.to)).toBe(true);
          expect(afterNames.has(pair.from)).toBe(false);
        }
      } finally {
        await rm(dotenvDir, { recursive: true, force: true });
      }
    },
    180_000,
  );
});
