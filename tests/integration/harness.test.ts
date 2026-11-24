/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Proof that the throwaway harness applies the repository migrations and
 * can show two transactions in flight. AC6c model choice (stated in the PR):
 * NewsletterSubscriber. Insert `{ email, source: "pending" }`. Both workers
 * `updateMany` where `id` and `source: "pending"`. Worker 0 writes
 * `source: "claimed-0"`. Worker 1 writes `source: "claimed-1"`.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  describeWithPostgres,
  probeLoopbackPort,
  runConcurrentTransactions,
} from "../helpers/postgres-harness";
import { assertMigrationLedger, migrationDirectoryNames } from "../helpers/migration-ledger";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function committedMigrationDirectories(): string[] {
  const root = join(REPO_ROOT, "prisma", "migrations");
  if (!existsSync(root)) {
    throw new Error(`prisma/migrations is missing at ${root}`);
  }
  const directories = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  return migrationDirectoryNames(directories);
}

function backendPid(value: unknown): number {
  const pid =
    typeof value === "bigint"
      ? Number(value)
      : typeof value === "number"
        ? value
        : Number.NaN;
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error(`pg_backend_pid returned ${String(value)}`);
  }
  return pid;
}

describeWithPostgres("throwaway PostgreSQL harness", (getDb) => {
  it("records every prisma/migrations directory in _prisma_migrations", async () => {
    const db = getDb();
    const url = new URL(db.databaseUrl);
    expect(url.hostname).toBe("127.0.0.1");
    expect(url.pathname).toBe("/conference_os_test");
    expect(url.username).toBe("postgres");
    expect(url.password).toBe("");
    expect(url.search).toBe("");

    const directories = committedMigrationDirectories();
    const rows = await db.client.$queryRaw<
      Array<{
        migration_name: string;
        finished_at: Date | null;
        rolled_back_at: Date | null;
      }>
    >`SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations`;
    assertMigrationLedger(directories, rows);
  });

  it("shows a NewsletterSubscriber write from client through newClient()", async () => {
    const db = getDb();
    const email = `harness-vis-${randomUUID()}@example.com`;
    await db.client.newsletterSubscriber.create({
      data: { email, source: "visibility" },
    });
    const other = db.newClient();
    const found = await other.newsletterSubscriber.findUnique({ where: { email } });
    expect(found?.source).toBe("visibility");
  });

  it(
    "commits exactly one of two concurrent NewsletterSubscriber claims",
    async () => {
      const db = getDb();
      for (let iteration = 0; iteration < 20; iteration += 1) {
        const email = `harness-race-${iteration}-${randomUUID()}@example.com`;
        const created = await db.client.newsletterSubscriber.create({
          data: { email, source: "pending" },
        });
        let arrivals = 0;
        let nextWriter = 0;
        const seenAtRelease: number[] = [];
        const pidByWriter: number[] = [];
        let releaseFirst: () => void = () => undefined;
        const holdFirst = new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          releaseFirst();
        };
        let firstHolding = false;
        let sawBlock = false;
        let counts: number[] = [];
        try {
          counts = await runConcurrentTransactions(db, 2, async (tx, waitAtBarrier) => {
            const writer = nextWriter;
            nextWriter += 1;
            const pidRows = await tx.$queryRaw<Array<{ pid: number | bigint }>>`
              SELECT pg_backend_pid() AS pid
            `;
            pidByWriter[writer] = backendPid(pidRows[0]?.pid);
            arrivals += 1;
            await waitAtBarrier();
            // Observed after the barrier returns. Both increments happen before
            // either worker waits, so a correct barrier of 2 reports 2 here.
            seenAtRelease.push(arrivals);
            if (writer === 0) {
              const updated = await tx.newsletterSubscriber.updateMany({
                where: { id: created.id, source: "pending" },
                data: { source: "claimed-0" },
              });
              firstHolding = true;
              let holdTimer: ReturnType<typeof setTimeout> | undefined;
              const holdExpired = new Promise<never>((_resolve, reject) => {
                holdTimer = setTimeout(
                  () => reject(new Error("first writer hold timed out")),
                  20_000,
                );
              });
              void holdExpired.catch(() => undefined);
              try {
                await Promise.race([holdFirst, holdExpired]);
              } finally {
                if (holdTimer) clearTimeout(holdTimer);
              }
              return updated.count;
            }
            try {
              const waitDeadline = Date.now() + 10_000;
              while (!firstHolding && Date.now() < waitDeadline) {
                await new Promise((resolve) => setTimeout(resolve, 15));
              }
              if (!firstHolding) {
                throw new Error("first writer did not hold its transaction open");
              }
              const secondPid = pidByWriter[writer];
              const firstPid = pidByWriter[0];
              if (!secondPid || !firstPid) {
                throw new Error("backend pids were not recorded before the updates");
              }
              // Prisma does not send the query until the promise is consumed.
              let updateResult: { count: number } | undefined;
              let updateError: unknown;
              const updateDone = tx.newsletterSubscriber
                .updateMany({
                  where: { id: created.id, source: "pending" },
                  data: { source: "claimed-1" },
                })
                .then(
                  (value) => {
                    updateResult = value;
                  },
                  (error: unknown) => {
                    updateError = error;
                  },
                );
              const blockedDeadline = Date.now() + 5_000;
              let blocked = false;
              while (Date.now() < blockedDeadline) {
                const locks = await db.client.$queryRaw<Array<{ blocked: number }>>`
                  SELECT 1 AS blocked
                  FROM pg_stat_activity
                  WHERE pid = ${secondPid}
                    AND ${firstPid} = ANY (pg_blocking_pids(pid))
                `;
                if (locks.length > 0) {
                  blocked = true;
                  break;
                }
                await new Promise((resolve) => setTimeout(resolve, 20));
              }
              if (!blocked) {
                throw new Error(
                  "second update was not blocked by the first transaction's row lock",
                );
              }
              sawBlock = true;
              release();
              await updateDone;
              if (updateError) throw updateError;
              if (!updateResult) throw new Error("second update produced no result");
              return updateResult.count;
            } finally {
              release();
            }
          });
        } finally {
          release();
        }
        expect(sawBlock).toBe(true);
        expect(pidByWriter).toHaveLength(2);
        expect(pidByWriter[0]).not.toBe(pidByWriter[1]);
        expect(seenAtRelease).toEqual([2, 2]);
        expect([...counts].sort((a, b) => a - b)).toEqual([0, 1]);
        const finalRow = await db.client.newsletterSubscriber.findUnique({
          where: { id: created.id },
        });
        expect(["claimed-0", "claimed-1"]).toContain(finalRow?.source);
      }
    },
    180_000,
  );

  it("refuses the bound port after stop and removes the temporary directory", async () => {
    const db = getDb();
    const url = new URL(db.databaseUrl);
    const port = Number(url.port);
    expect(port).toBeGreaterThan(0);
    expect(port).not.toBe(5432);
    const directoryRows = await db.client.$queryRaw<Array<{ data_directory: string }>>`
      SELECT setting AS data_directory FROM pg_settings WHERE name = 'data_directory'
    `;
    const dataDirectory = directoryRows[0]?.data_directory;
    if (!dataDirectory) throw new Error("data_directory was not reported");
    const ownedRoot = dirname(dataDirectory);
    expect(existsSync(ownedRoot)).toBe(true);
    expect(await probeLoopbackPort(port)).toBe("OK");
    await db.stop();
    expect(await probeLoopbackPort(port)).toBe("ECONNREFUSED");
    expect(existsSync(ownedRoot)).toBe(false);
    expect(existsSync(dataDirectory)).toBe(false);
  });
});
