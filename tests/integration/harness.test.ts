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
import { connect as connectTcp } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  describeWithPostgres,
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

function harnessDirectories(): string[] {
  return readdirSync(tmpdir()).filter((name) => name.startsWith("cos-pg-harness-"));
}

function connectToPort(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connectTcp({ host: "127.0.0.1", port });
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    socket.setTimeout(2_000);
    socket.once("connect", () => {
      socket.end();
      resolve();
    });
    socket.once("timeout", () => {
      fail(new Error(`timed out connecting to 127.0.0.1:${port}`));
    });
    socket.once("error", fail);
  });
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
        const pids: number[] = [];
        const counts = await runConcurrentTransactions(db, 2, async (tx, waitAtBarrier) => {
          const writer = nextWriter;
          nextWriter += 1;
          const pidRows = await tx.$queryRaw<Array<{ pid: number | bigint }>>`
            SELECT pg_backend_pid() AS pid
          `;
          pids.push(backendPid(pidRows[0]?.pid));
          arrivals += 1;
          await waitAtBarrier();
          // Observed after the barrier returns. Both increments happen before
          // either worker waits, so a correct barrier of 2 reports 2 here.
          seenAtRelease.push(arrivals);
          const updated = await tx.newsletterSubscriber.updateMany({
            where: { id: created.id, source: "pending" },
            data: { source: writer === 0 ? "claimed-0" : "claimed-1" },
          });
          return updated.count;
        });
        expect(pids).toHaveLength(2);
        expect(pids[0]).not.toBe(pids[1]);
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
    const before = harnessDirectories();
    expect(before.length).toBeGreaterThan(0);
    await connectToPort(port);
    await db.stop();
    await expect(connectToPort(port)).rejects.toThrow();
    for (const name of before) {
      expect(existsSync(join(tmpdir(), name))).toBe(false);
    }
  });
});
