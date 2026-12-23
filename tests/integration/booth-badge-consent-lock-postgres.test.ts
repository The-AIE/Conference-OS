/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { readBadgeHolderForShare } from "@/lib/booth-lead-capture";
import {
  lockSponsorConsentForDisclosure,
  lockSponsorConsentForExport,
  lockSponsorConsentForWithdrawal,
} from "@/lib/sponsor-consent";

/**
 * Fixture transactions hold locks while probes wait up to 10s per stage, so
 * they must outlive Prisma's 5s default or Prisma rolls the holder back
 * mid-schedule (CodeRabbit r4684772472). Each test's own deadline covers the
 * whole schedule and cleanup.
 */
const FIXTURE_TRANSACTIONS = { maxWait: 20_000, timeout: 120_000 } as const;
const TEST_DEADLINE_MS = 150_000;

function postgresBinDir(): string | null {
  try {
    const directory = execFileSync("pg_config", ["--bindir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return existsSync(join(directory, "initdb")) && existsSync(join(directory, "pg_ctl"))
      ? directory
      : null;
  } catch {
    return null;
  }
}

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  if (!port) throw new Error("Could not reserve a PostgreSQL test port");
  return port;
}

const POSTGRES_BIN = postgresBinDir();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Backend pid of the connection running `tx`. */
async function backendPid(tx: { $queryRaw: PrismaClient["$queryRaw"] }): Promise<number> {
  const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  return pid;
}

/**
 * Poll until some backend is blocked by `holderPid` itself, per
 * pg_blocking_pids (any lock type: advisory, or the row lock a transfer's
 * UPDATE waits on), and return that backend's pid. Fails after 10s, so a test
 * never passes on a race it didn't set up.
 */
async function waitForWaiter(observer: PrismaClient, holderPid: number): Promise<number> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const rows = await observer.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity
      WHERE ${holderPid}::int = ANY(pg_blocking_pids(pid))`;
    if (rows.length > 0) return rows[0].pid;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for a backend blocked by ${holderPid}`);
    await sleep(20);
  }
}

/** Resolve a deferred so a transaction can be held open until the test releases it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

// These suites are the only coverage that sees real lock ordering; in CI a
// missing PostgreSQL install must fail loudly, not skip.
it("has PostgreSQL server binaries when running in CI", () => {
  if (process.env.CI) expect(POSTGRES_BIN, "install PostgreSQL server binaries (pg_config, initdb, pg_ctl)").not.toBeNull();
});

describe.runIf(Boolean(POSTGRES_BIN))("booth badge capture locks (PostgreSQL)", () => {
  let directory = "";
  let dataDirectory = "";
  let serverStarted = false;
  let first: PrismaClient;
  let second: PrismaClient;
  let third: PrismaClient;
  let observer: PrismaClient;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "cos-badge-lock-"));
    dataDirectory = join(directory, "data");
    const port = await availablePort();
    const bin = POSTGRES_BIN as string;
    execFileSync(
      join(bin, "initdb"),
      ["-D", dataDirectory, "--auth=trust", "--username=postgres", "--encoding=UTF8", "--no-locale"],
      { stdio: "ignore" }
    );
    execFileSync(
      join(bin, "pg_ctl"),
      ["-D", dataDirectory, "-l", join(directory, "postgres.log"), "-o", `-F -p ${port} -h 127.0.0.1 -k ${directory}`, "-w", "start"],
      { stdio: "ignore" }
    );
    serverStarted = true;
    const url = `postgresql://postgres@127.0.0.1:${port}/postgres`;
    // Two clients, so the competing transactions use separate connections.
    first = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), transactionOptions: FIXTURE_TRANSACTIONS });
    second = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), transactionOptions: FIXTURE_TRANSACTIONS });
    third = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), transactionOptions: FIXTURE_TRANSACTIONS });
    observer = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), transactionOptions: FIXTURE_TRANSACTIONS });
    await first.$executeRawUnsafe(
      `CREATE TYPE "RegistrationStatus" AS ENUM ('PENDING', 'CONFIRMED', 'CHECKED_IN', 'CANCELLED')`
    );
    await first.$executeRawUnsafe(`CREATE TABLE "Registration" (
      id text PRIMARY KEY,
      "qrCode" text NOT NULL UNIQUE,
      status "RegistrationStatus" NOT NULL,
      "clerkUserId" text,
      "firstName" text,
      "lastName" text,
      email text NOT NULL,
      organization text,
      "jobTitle" text
    )`);
    await first.$executeRawUnsafe(`INSERT INTO "Registration"
      (id, "qrCode", status, "clerkUserId", "firstName", "lastName", email, organization, "jobTitle") VALUES
      ('reg-1', 'badge-1', 'CONFIRMED', 'user_ada', 'Ada', 'Lovelace', 'ada@example.com', 'Engines', 'Programmer'),
      ('reg-2', 'badge-2', 'CANCELLED', 'user_bob', 'Bob', NULL, 'bob@example.com', NULL, NULL)`);
  }, 60_000);

  afterAll(async () => {
    await first?.$disconnect();
    await second?.$disconnect();
    await third?.$disconnect();
    await observer?.$disconnect();
    if (dataDirectory && serverStarted) {
      execFileSync(join(POSTGRES_BIN as string, "pg_ctl"), ["-D", dataDirectory, "-m", "fast", "-w", "stop"], {
        stdio: "ignore",
      });
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  type Tx = Parameters<typeof lockSponsorConsentForDisclosure>[0];
  type Locker = (tx: Tx) => Promise<void>;
  const scanOf = (email: string, eventId = "evt-1"): Locker => (tx) =>
    lockSponsorConsentForDisclosure(tx, eventId, email);
  const withdrawalOf = (email: string, eventId = "evt-1"): Locker => (tx) =>
    lockSponsorConsentForWithdrawal(tx, eventId, email);
  const exportOf = (eventId = "evt-1"): Locker => (tx) => lockSponsorConsentForExport(tx, eventId);

  /**
   * Hold `holderLock` in one transaction, start a transaction taking
   * `contenderLock` on another connection, and prove from pg_blocking_pids
   * that it is blocked by the holder before releasing. The holder is always
   * released, even when an assertion fails.
   */
  async function holdWhileContenderWaits(holderLock: Locker, contenderLock: Locker): Promise<string[]> {
    const order: string[] = [];
    const locked = gate();
    const release = gate();
    let holderPid = 0;
    const holder = first.$transaction(async (tx) => {
      await holderLock(tx);
      holderPid = await backendPid(tx);
      order.push("holder locked");
      locked.open();
      await release.wait;
      order.push("holder done");
    });
    let pending: Promise<unknown> | null = null;
    try {
      await locked.wait;
      pending = second.$transaction((tx) => contenderLock(tx)).then(() => order.push("contender locked"));
      await waitForWaiter(observer, holderPid);
      expect(order).toEqual(["holder locked"]);
    } finally {
      release.open();
      await holder;
      await pending;
    }
    return order;
  }

  /** Hold `holderLock` and show `contenderLock` gets through while it is held. */
  async function contenderGetsThrough(holderLock: Locker, contenderLock: Locker): Promise<void> {
    const locked = gate();
    const release = gate();
    const holder = first.$transaction(async (tx) => {
      await holderLock(tx);
      locked.open();
      await release.wait;
    });
    try {
      await locked.wait;
      await expect(
        second.$transaction(async (tx) => {
          await contenderLock(tx);
          return "done";
        })
      ).resolves.toBe("done");
    } finally {
      release.open();
      await holder;
    }
  }

  const BLOCKED = ["holder locked", "holder done", "contender locked"];

  it("makes a withdrawal wait for a badge capture of the same attendee", async () => {
    expect(await holdWhileContenderWaits(scanOf("ada@example.com"), withdrawalOf("ada@example.com"))).toEqual(BLOCKED);
  }, TEST_DEADLINE_MS);

  it("makes a badge capture wait for a withdrawal of the same attendee, whatever the address's case", async () => {
    expect(await holdWhileContenderWaits(withdrawalOf("ada@example.com"), scanOf(" Ada@Example.com "))).toEqual(BLOCKED);
  }, TEST_DEADLINE_MS);

  it("lets badge captures of one attendee run side by side", async () => {
    await contenderGetsThrough(scanOf("ada@example.com"), scanOf("ada@example.com"));
  }, TEST_DEADLINE_MS);

  it("never holds up another attendee's scan behind a withdrawal", async () => {
    await contenderGetsThrough(withdrawalOf("ada@example.com"), scanOf("grace@example.com"));
  }, TEST_DEADLINE_MS);

  it("makes a withdrawal wait for an export, and an export wait for a withdrawal", async () => {
    expect(await holdWhileContenderWaits(exportOf(), withdrawalOf("ada@example.com"))).toEqual(BLOCKED);
    expect(await holdWhileContenderWaits(withdrawalOf("ada@example.com"), exportOf())).toEqual(BLOCKED);
  }, TEST_DEADLINE_MS);

  it("never holds up a badge scan behind an export", async () => {
    await contenderGetsThrough(exportOf(), scanOf("ada@example.com"));
  }, TEST_DEADLINE_MS);

  it("doesn't block consent decisions for a different event", async () => {
    await contenderGetsThrough(withdrawalOf("ada@example.com", "evt-1"), withdrawalOf("ada@example.com", "evt-2"));
    await contenderGetsThrough(exportOf("evt-1"), exportOf("evt-2"));
  }, TEST_DEADLINE_MS);

  it("queues a new capture behind a waiting withdrawal of the same attendee, so withdrawals can't starve", async () => {
    // Capture A holds the attendee's shared lock; a withdrawal waits on it;
    // capture B, arriving later, must queue behind the withdrawal.
    const locked = gate();
    const release = gate();
    let holderPid = 0;
    // Each transaction draws from a sequence once its locks are granted, so
    // the order is the server's, not the order results reach the clients.
    await first.$executeRawUnsafe(`CREATE SEQUENCE IF NOT EXISTS lock_grant_order`);
    const granted = async (tx: { $queryRaw: PrismaClient["$queryRaw"] }) =>
      (await tx.$queryRaw<{ n: number }[]>`SELECT nextval('lock_grant_order')::int AS n`)[0].n;
    let withdrawalTurn = 0;
    let captureBTurn = 0;
    const captureA = first.$transaction(async (tx) => {
      await scanOf("ada@example.com")(tx);
      holderPid = await backendPid(tx);
      locked.open();
      await release.wait;
    });
    let pendingWithdrawal: Promise<unknown> | null = null;
    let captureB: Promise<unknown> | null = null;
    try {
      await locked.wait;
      pendingWithdrawal = second.$transaction(async (tx) => {
        await withdrawalOf("ada@example.com")(tx);
        withdrawalTurn = await granted(tx);
      });
      const withdrawalPid = await waitForWaiter(observer, holderPid);
      captureB = third.$transaction(async (tx) => {
        await scanOf("ada@example.com")(tx);
        captureBTurn = await granted(tx);
      });
      await waitForWaiter(observer, withdrawalPid);
      expect([withdrawalTurn, captureBTurn]).toEqual([0, 0]);
    } finally {
      release.open();
      await Promise.allSettled([captureA, pendingWithdrawal, captureB]);
    }
    expect(withdrawalTurn).toBeGreaterThan(0);
    expect(captureBTurn).toBeGreaterThan(withdrawalTurn);
  }, TEST_DEADLINE_MS);

  it("re-reads the holder only while the badge still matches a scannable registration", async () => {
    await expect(
      first.$transaction((tx) => readBadgeHolderForShare(tx, { registrationId: "reg-1", badgeCode: "badge-1" }))
    ).resolves.toEqual({
      clerkUserId: "user_ada",
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      organization: "Engines",
      jobTitle: "Programmer",
    });
    await expect(
      first.$transaction((tx) => readBadgeHolderForShare(tx, { registrationId: "reg-1", badgeCode: "badge-old" }))
    ).resolves.toBeNull();
    await expect(
      first.$transaction((tx) => readBadgeHolderForShare(tx, { registrationId: "reg-2", badgeCode: "badge-2" }))
    ).resolves.toBeNull();
  }, TEST_DEADLINE_MS);

  it("makes a ticket transfer wait until the capture that read the holder commits", async () => {
    const order: string[] = [];
    const read = gate();
    const release = gate();
    let capturePid = 0;
    const capture = first.$transaction(async (tx) => {
      const holder = await readBadgeHolderForShare(tx, { registrationId: "reg-1", badgeCode: "badge-1" });
      capturePid = await backendPid(tx);
      order.push(`capture read ${holder?.email}`);
      read.open();
      await release.wait;
      order.push("capture done");
    });
    let transfer: Promise<unknown> | null = null;
    try {
      await read.wait;
      transfer = second
        .$executeRaw`UPDATE "Registration" SET email = 'grace@example.com', "qrCode" = 'badge-1b' WHERE id = 'reg-1'`
        .then(() => order.push("transfer written"));
      // The UPDATE is queued behind the capture's FOR SHARE row lock.
      await waitForWaiter(observer, capturePid);
      expect(order).toEqual(["capture read ada@example.com"]);
    } finally {
      release.open();
      await capture;
      await transfer;
    }
    expect(order).toEqual(["capture read ada@example.com", "capture done", "transfer written"]);
    await expect(
      first.$transaction((tx) => readBadgeHolderForShare(tx, { registrationId: "reg-1", badgeCode: "badge-1" }))
    ).resolves.toBeNull();
  }, TEST_DEADLINE_MS);
});
