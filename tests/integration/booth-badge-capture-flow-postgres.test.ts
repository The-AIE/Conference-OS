/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * End-to-end badge capture against a real PostgreSQL cluster with the full
 * committed migration history: a withdrawal that commits while a capture or
 * replay is waiting on the consent lock must win.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ client: null as unknown as object }));
vi.mock("@/lib/db", () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, property) {
        const client = holder.client as Record<PropertyKey, unknown>;
        const value = client[property];
        return typeof value === "function" ? value.bind(client) : value;
      },
    }
  ),
}));

import { BADGE_SHARING_OFF, captureBoothLead } from "@/lib/booth-lead-capture";
import { hashBoothStaffToken } from "@/lib/booth-staff-tokens";
import {
  lockBadgeScanChoice,
  lockSponsorConsentForWithdrawal,
  recordBadgeScanSharingChoice,
  recordSponsorDataSharingConsent,
  withdrawSponsorDataSharingConsent,
} from "@/lib/sponsor-consent";

/**
 * Fixture transactions hold locks while probes wait per stage, so
 * they must outlive Prisma's 5s default or Prisma rolls the holder back
 * mid-schedule (CodeRabbit r4684772472). Each test's own deadline covers the
 * whole schedule and cleanup.
 */
const FIXTURE_TRANSACTIONS = { maxWait: 20_000, timeout: 120_000 } as const;
const TEST_DEADLINE_MS = 150_000;
/**
 * The probes below often watch a capture or replay transaction, which runs
 * with a 10s timeout (`captureBoothLead` in src/lib/booth-lead-capture.ts).
 * A probe gives up well before that, so a missed lock wait is reported as
 * the probe's error rather than as the capture rolling back
 * (CodeRabbit r4685371578).
 */
const PROBE_DEADLINE_MS = 4_000;

function postgresBinDir(): string | null {
  try {
    const directory = execFileSync("pg_config", ["--bindir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return ["initdb", "pg_ctl", "psql"].every((tool) => existsSync(join(directory, tool)))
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

function gate(): { wait: Promise<void>; open: () => void } {
  let open = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/**
 * Poll until at least `count` backends are blocked by `holderPid` itself, per
 * pg_blocking_pids, and return the first one's pid. Fails after
 * PROBE_DEADLINE_MS.
 */
async function waitForBlockedBy(
  client: PrismaClient,
  holderPid: number,
  count = 1,
  deadline = Date.now() + PROBE_DEADLINE_MS
): Promise<number> {
  const timedOut = () => new Error(`Timed out waiting for ${count} backend(s) blocked by ${holderPid}`);
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw timedOut();
    // Bound the in-flight query by the time left, and accept no result that
    // arrives after the deadline, so a slow probe can't release a blocker
    // late (CodeRabbit r4690004147).
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rows = await Promise.race([
      client.$queryRaw<{ pid: number }[]>`
        SELECT pid FROM pg_stat_activity
        WHERE ${holderPid}::int = ANY(pg_blocking_pids(pid))
        ORDER BY backend_start`,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timedOut()), remaining);
      }),
    ]).finally(() => clearTimeout(timer));
    if (Date.now() > deadline) throw timedOut();
    if (rows.length >= count) return rows[0].pid;
    await sleep(20);
  }
}

/**
 * Wait until a fixture transaction signals that it holds its lock. If the
 * transaction settles first (it failed, or returned without signalling),
 * fail at once with its error instead of waiting out the test deadline
 * (CodeRabbit r4689764453).
 */
async function heldBy(ready: Promise<void>, transaction: Promise<unknown>, what: string): Promise<void> {
  await Promise.race([
    ready,
    transaction.then(() => {
      throw new Error(`${what} finished before it held its lock`);
    }),
  ]);
}

/**
 * Time from starting the replay to releasing its blocker: both probes in that
 * window share it, and it stays well inside the replay's 10s create
 * transaction, so a slow probe fails the probe, not the replay (CodeRabbit
 * r4689764445).
 */
const REPLAY_SCHEDULE_MS = 6_000;

const RAW_TOKEN = "B".repeat(43);
const DEVICE = "device-fingerprint-flow";
const ADA = {
  email: "ada@example.com",
  clerkUserId: "user_ada",
  qrCode: "badge-ada-0001",
};

// These suites are the only coverage that sees real lock ordering; in CI a
// missing PostgreSQL install must fail loudly, not skip.
it("has PostgreSQL server binaries when running in CI", () => {
  if (process.env.CI) expect(POSTGRES_BIN, "install PostgreSQL server binaries (pg_config, initdb, pg_ctl)").not.toBeNull();
});

describe.runIf(Boolean(POSTGRES_BIN))("booth badge capture flow (PostgreSQL)", () => {
  let directory = "";
  let dataDirectory = "";
  let serverStarted = false;
  let app: PrismaClient;
  let other: PrismaClient;
  let observer: PrismaClient;
  let eventId = "";
  let eventSponsorId = "";
  let ticketTypeId = "";
  let tokenId = "";
  let keyCounter = 0;
  const originalKey = process.env.SECRETS_ENCRYPTION_KEY;
  const originalPlaintext = process.env.ALLOW_PLAINTEXT_PII_DEV;

  /**
   * The server log records each failed statement. A replay's insert attempt
   * hitting the idempotency key shows up here, so a test can prove the replay
   * took the unique-violation path, and when.
   */
  const leadKeyViolations = () =>
    (
      readFileSync(join(directory, "postgres.log"), "utf8").match(
        /duplicate key value violates unique constraint "Lead_capturedByTokenId_idempotencyKey_key"/g
      ) ?? []
    ).length;

  const nextKey = () => `00000000-0000-4000-8000-${String(++keyCounter).padStart(12, "0")}`;
  const scan = (idempotencyKey: string, badgeCode: string = ADA.qrCode) =>
    captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE,
      idempotencyKey,
      badgeCode,
    });

  async function grantConsent() {
    await recordSponsorDataSharingConsent(app, {
      eventId,
      attendeeEmail: ADA.email,
      clerkUserId: ADA.clerkUserId,
      granted: true,
      eventName: "Flow Conf",
    });
  }

  beforeAll(async () => {
    delete process.env.SECRETS_ENCRYPTION_KEY;
    process.env.ALLOW_PLAINTEXT_PII_DEV = "1";
    directory = await mkdtemp(join(tmpdir(), "cos-badge-flow-"));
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
    // The committed migration history, in order, as `prisma migrate deploy` applies it.
    const migrations = join(process.cwd(), "prisma", "migrations");
    for (const name of readdirSync(migrations).filter((entry) => /^\d{14}_/.test(entry)).sort()) {
      execFileSync(
        join(bin, "psql"),
        ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-f", join(migrations, name, "migration.sql")],
        { stdio: ["ignore", "ignore", "pipe"] }
      );
    }
    const url = `postgresql://postgres@127.0.0.1:${port}/postgres`;
    app = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), transactionOptions: FIXTURE_TRANSACTIONS });
    other = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), transactionOptions: FIXTURE_TRANSACTIONS });
    observer = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), transactionOptions: FIXTURE_TRANSACTIONS });
    holder.client = app;

    const event = await app.event.create({
      data: {
        name: "Flow Conf",
        slug: "flow-conf",
        startDate: new Date("2027-04-18T13:00:00Z"),
        endDate: new Date("2027-04-20T21:00:00Z"),
      },
    });
    eventId = event.id;
    const sponsor = await app.sponsor.create({
      data: { companyName: "Acme", contactName: "Sam", contactEmail: "sam@acme.example" },
    });
    const tier = await app.sponsorTier.create({
      data: { name: "Gold", price: 1000, benefits: {}, logoSize: "medium" },
    });
    const eventSponsor = await app.eventSponsor.create({
      data: { eventId, sponsorId: sponsor.id, tierId: tier.id },
    });
    eventSponsorId = eventSponsor.id;
    const ticketType = await app.ticketType.create({
      data: { eventId, name: "General", price: 0, quantity: 100 },
    });
    ticketTypeId = ticketType.id;
    await app.registration.create({
      data: {
        eventId,
        ticketTypeId: ticketType.id,
        firstName: "Ada",
        lastName: "Lovelace",
        email: ADA.email,
        clerkUserId: ADA.clerkUserId,
        qrCode: ADA.qrCode,
        status: "CONFIRMED",
      },
    });
    const token = await app.boothStaffToken.create({
      data: {
        eventSponsorId,
        tokenHash: hashBoothStaffToken(RAW_TOKEN),
        issuedByUserId: "user_organizer",
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });
    tokenId = token.id;
  }, 180_000);

  afterAll(async () => {
    await app?.$disconnect();
    await other?.$disconnect();
    await observer?.$disconnect();
    if (dataDirectory && serverStarted) {
      execFileSync(join(POSTGRES_BIN as string, "pg_ctl"), ["-D", dataDirectory, "-m", "fast", "-w", "stop"], {
        stdio: "ignore",
      });
    }
    if (directory) await rm(directory, { recursive: true, force: true });
    if (originalKey === undefined) delete process.env.SECRETS_ENCRYPTION_KEY;
    else process.env.SECRETS_ENCRYPTION_KEY = originalKey;
    if (originalPlaintext === undefined) delete process.env.ALLOW_PLAINTEXT_PII_DEV;
    else process.env.ALLOW_PLAINTEXT_PII_DEV = originalPlaintext;
  });

  it("saves a consenting attendee's lead with its disclosure audit", async () => {
    await grantConsent();
    const result = await scan(nextKey());

    expect(result).toMatchObject({ ok: true, created: true, lead: { email: ADA.email, firstName: "Ada" } });
    const audits = await app.auditLog.count({ where: { action: "sponsor_attendee.booth_scan_disclose" } });
    expect(audits).toBe(1);
  });

  it("writes no lead or audit when a withdrawal commits while the capture waits on the consent lock", async () => {
    await grantConsent();
    const leadsBefore = await app.lead.count();
    const auditsBefore = await app.auditLog.count();

    const release = gate();
    const locked = gate();
    let withdrawalPid = 0;
    const withdrawal = other.$transaction(async (tx) => {
      const subject = { eventId, attendeeEmail: ADA.email };
      await lockSponsorConsentForWithdrawal(tx, eventId, ADA.email);
      await withdrawSponsorDataSharingConsent(tx, subject);
      [{ pid: withdrawalPid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      locked.open();
      await release.wait;
    });
    let capture: ReturnType<typeof scan> | undefined;
    try {
      await heldBy(locked.wait, withdrawal, "The withdrawal");
      capture = scan(nextKey());
      // The capture's transaction is queued on the lock the withdrawal holds.
      await waitForBlockedBy(observer, withdrawalPid);
    } finally {
      // Let both finish even if the probe failed, so its error is the one reported.
      release.open();
      await Promise.allSettled([withdrawal, capture]);
    }

    await expect(capture).resolves.toEqual({
      ok: false,
      sharingOff: true,
      error: BADGE_SHARING_OFF,
    });
    expect(await app.lead.count()).toBe(leadsBefore);
    expect(await app.auditLog.count()).toBe(auditsBefore);
  }, TEST_DEADLINE_MS);

  it("returns no contact details when a withdrawal commits between a replay's insert and its consent re-check", async () => {
    await grantConsent();
    const key = nextKey();
    await expect(scan(key)).resolves.toMatchObject({ ok: true, created: true });

    // A third transaction holds the lock so the replay's create transaction
    // queues first and the withdrawal second; PostgreSQL grants waiters in
    // queue order. Every step below waits on pg_locks, not on a timer.
    const subject = { eventId, attendeeEmail: ADA.email };
    const blockerLocked = gate();
    const blockerReleased = gate();
    const withdrawalLocked = gate();
    const withdrawalCommit = gate();
    let blockerPid = 0;
    let withdrawalPid = 0;
    const started: Promise<unknown>[] = [];
    let replay: ReturnType<typeof scan> | undefined;
    try {
      const blocker = app.$transaction(async (tx) => {
        await lockSponsorConsentForWithdrawal(tx, eventId, ADA.email);
        [{ pid: blockerPid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        blockerLocked.open();
        await blockerReleased.wait;
      });
      started.push(blocker);
      await heldBy(blockerLocked.wait, blocker, "The blocker");

      replay = scan(key);
      started.push(replay);
      const replayDeadline = Date.now() + REPLAY_SCHEDULE_MS;
      const replayCreatePid = await waitForBlockedBy(observer, blockerPid, 1, replayDeadline);

      const violationsBefore = leadKeyViolations();
      let violationsWhenWithdrawalLocked = -1;
      const withdrawal = other.$transaction(async (tx) => {
        await lockSponsorConsentForWithdrawal(tx, eventId, ADA.email);
        [{ pid: withdrawalPid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        // By the time the withdrawal holds the lock, the replay's create
        // transaction has already run with consent active and hit the key.
        violationsWhenWithdrawalLocked = leadKeyViolations();
        const { withdrawnCount } = await withdrawSponsorDataSharingConsent(tx, subject);
        expect(withdrawnCount).toBeGreaterThan(0);
        withdrawalLocked.open();
        await withdrawalCommit.wait;
      });
      started.push(withdrawal);
      // The replay's create transaction and the withdrawal both wait on the blocker.
      await waitForBlockedBy(observer, blockerPid, 2, replayDeadline);

      // Release the blocker: the replay's create transaction gets the lock,
      // sees consent still active, hits the unique key and rolls back; then
      // the withdrawal gets the lock and withdraws, uncommitted.
      blockerReleased.open();
      await blocker;
      await heldBy(withdrawalLocked.wait, withdrawal, "The withdrawal");
      expect(violationsWhenWithdrawalLocked).toBe(violationsBefore + 1);

      // The replay's consent re-check is now queued on the withdrawal's lock.
      await waitForBlockedBy(observer, withdrawalPid);
      let settled = false;
      void replay.then(() => {
        settled = true;
      });
      await sleep(100);
      expect(settled).toBe(false);
      expect(replayCreatePid).toBeGreaterThan(0);

      withdrawalCommit.open();
      await withdrawal;
    } finally {
      // Open every gate and let every started transaction finish even when a
      // probe or assertion failed, so no fixture keeps its lock until its
      // 120s timeout (CodeRabbit r4685552287).
      blockerReleased.open();
      withdrawalCommit.open();
      await Promise.allSettled(started);
    }

    const result = await replay;
    expect(result).toMatchObject({
      ok: true,
      created: false,
      lead: { firstName: null, lastName: null, email: null, companyName: null, jobTitle: null },
    });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace|example\.com/i);
    expect(await app.lead.count({ where: { capturedByTokenId: tokenId, idempotencyKey: key } })).toBe(1);
  }, TEST_DEADLINE_MS);

  it("replays with details while the attendee is still sharing", async () => {
    await grantConsent();
    const key = nextKey();
    await scan(key);
    await expect(scan(key)).resolves.toMatchObject({
      ok: true,
      created: false,
      lead: { email: ADA.email, firstName: "Ada" },
    });
  });

  it("keeps a colleague's grant, recorded under the buyer's account, through the buyer's withdrawal", async () => {
    // Bo bought Cy's ticket; Cy's registration and grant carry Bo's Clerk id.
    // Bo withdraws his own sharing: by email only, so Cy's choice stands and
    // Cy's badge still shares. (People unique to this test: the suite's
    // database is shared across tests.)
    const BO = { email: "bo.buyer@example.com", clerkUserId: "user_bo", qrCode: "badge-bo-0001" };
    const CY = { email: "cy.colleague@example.com", qrCode: "badge-cy-0001" };
    for (const [person, first] of [[BO, "Bo"], [CY, "Cy"]] as const) {
      await app.registration.create({
        data: {
          eventId,
          ticketTypeId,
          firstName: first,
          lastName: "Tester",
          email: person.email,
          clerkUserId: BO.clerkUserId,
          qrCode: person.qrCode,
          status: "CONFIRMED",
        },
      });
      await recordSponsorDataSharingConsent(app, {
        eventId,
        attendeeEmail: person.email,
        clerkUserId: BO.clerkUserId,
        granted: true,
        eventName: "Flow Conf",
      });
    }

    const { withdrawnCount } = await app.$transaction(async (tx) => {
      await lockSponsorConsentForWithdrawal(tx, eventId, BO.email);
      return withdrawSponsorDataSharingConsent(tx, { eventId, attendeeEmail: BO.email });
    });
    expect(withdrawnCount).toBe(1);

    await expect(scan(nextKey(), BO.qrCode)).resolves.toEqual({
      ok: false,
      sharingOff: true,
      error: BADGE_SHARING_OFF,
    });
    await expect(scan(nextKey(), CY.qrCode)).resolves.toMatchObject({
      ok: true,
      created: true,
      lead: { email: CY.email, firstName: "Cy" },
    });
  });

  it("never holds a scan of one attendee behind another attendee's withdrawal", async () => {
    await grantConsent();
    const release = gate();
    const locked = gate();
    const withdrawal = other.$transaction(async (tx) => {
      await lockSponsorConsentForWithdrawal(tx, eventId, "someone-else@example.com");
      locked.open();
      await release.wait;
    });
    try {
      await heldBy(locked.wait, withdrawal, "The other attendee's withdrawal");
      await expect(scan(nextKey())).resolves.toMatchObject({ ok: true, created: true });
    } finally {
      release.open();
      await withdrawal;
    }
  }, TEST_DEADLINE_MS);

  /** A registration for someone this test alone uses (the database is shared). */
  async function register(person: { email: string; first: string; qrCode: string; clerkUserId?: string }) {
    await app.registration.create({
      data: {
        eventId,
        ticketTypeId,
        firstName: person.first,
        lastName: "Tester",
        email: person.email,
        clerkUserId: person.clerkUserId ?? null,
        qrCode: person.qrCode,
        status: "CONFIRMED",
      },
    });
  }

  it("shares nothing before the holder is shown the disclosure, shares after, and stops once a badge-scan opt-out commits, even mid-capture", async () => {
    const EVE = { email: "eve.default@example.com", first: "Eve", qrCode: "badge-eve-0001" };
    await register(EVE);

    // No consent rows (a transfer or an import): never shown the disclosure,
    // so nothing is shared (owner decision 2026-11-24, #329 r4683956811).
    const noLeads = await app.lead.count();
    await expect(scan(nextKey(), EVE.qrCode)).resolves.toEqual({ ok: false, sharingOff: true, error: BADGE_SHARING_OFF });
    expect(await app.lead.count()).toBe(noLeads);

    // The registration form showed her the disclosure and she left sharing on.
    await recordBadgeScanSharingChoice(app, { eventId, attendeeEmail: EVE.email, sharing: true, eventName: "Flow Conf" });
    await expect(scan(nextKey(), EVE.qrCode)).resolves.toMatchObject({
      ok: true,
      created: true,
      lead: { email: EVE.email, firstName: "Eve" },
    });
    const audit = await app.auditLog.findFirst({
      where: { action: "sponsor_attendee.booth_scan_disclose" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.diff).toMatchObject({ basis: "badge_scan_consent", sharingBasis: "choice" });

    // Eve turns it off while a second scan waits on her lock.
    const leadsBefore = await app.lead.count();
    const release = gate();
    const locked = gate();
    let optOutPid = 0;
    const optOut = other.$transaction(async (tx) => {
      await lockBadgeScanChoice(tx, eventId, EVE.email);
      await recordBadgeScanSharingChoice(tx, { eventId, attendeeEmail: EVE.email, sharing: false, eventName: "Flow Conf" });
      [{ pid: optOutPid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      locked.open();
      await release.wait;
    });
    let capture: ReturnType<typeof scan> | undefined;
    try {
      await heldBy(locked.wait, optOut, "Eve's opt-out");
      capture = scan(nextKey(), EVE.qrCode);
      await waitForBlockedBy(observer, optOutPid);
    } finally {
      release.open();
      await Promise.allSettled([optOut, capture]);
    }

    await expect(capture).resolves.toEqual({ ok: false, sharingOff: true, error: BADGE_SHARING_OFF });
    expect(await app.lead.count()).toBe(leadsBefore);

    // Turned back on: scans share again.
    await recordBadgeScanSharingChoice(app, { eventId, attendeeEmail: EVE.email, sharing: true, eventName: "Flow Conf" });
    await expect(scan(nextKey(), EVE.qrCode)).resolves.toMatchObject({ ok: true, created: true });
  }, TEST_DEADLINE_MS);

  it("never lets a buyer's badge-scan choice decide for a colleague whose registration carries the buyer's account", async () => {
    // Dee bought Fay's ticket, so Fay's registration carries Dee's Clerk id.
    const DEE = { email: "dee.buyer@example.com", first: "Dee", qrCode: "badge-dee-0001", clerkUserId: "user_dee" };
    const FAY = { email: "fay.colleague@example.com", first: "Fay", qrCode: "badge-fay-0001", clerkUserId: "user_dee" };
    await register(DEE);
    await register(FAY);
    // Both were shown the disclosure on the form and left sharing on; Fay's
    // row carries Dee's account, as a bought ticket's does.
    for (const holder of [DEE, FAY]) {
      await recordBadgeScanSharingChoice(app, { eventId, attendeeEmail: holder.email, clerkUserId: DEE.clerkUserId, sharing: true, eventName: "Flow Conf" });
    }

    // Dee turns scans off for herself; Fay's badge still shares.
    await recordBadgeScanSharingChoice(app, { eventId, attendeeEmail: DEE.email, clerkUserId: DEE.clerkUserId, sharing: false, eventName: "Flow Conf" });
    await expect(scan(nextKey(), DEE.qrCode)).resolves.toMatchObject({ ok: false, sharingOff: true });
    await expect(scan(nextKey(), FAY.qrCode)).resolves.toMatchObject({ ok: true, created: true, lead: { email: FAY.email } });

    // Fay turns hers off, recorded under Dee's account id; Dee turning hers
    // back on doesn't change Fay's.
    await recordBadgeScanSharingChoice(app, { eventId, attendeeEmail: FAY.email, clerkUserId: DEE.clerkUserId, sharing: false, eventName: "Flow Conf" });
    await recordBadgeScanSharingChoice(app, { eventId, attendeeEmail: DEE.email, clerkUserId: DEE.clerkUserId, sharing: true, eventName: "Flow Conf" });
    await expect(scan(nextKey(), FAY.qrCode)).resolves.toMatchObject({ ok: false, sharingOff: true });
    await expect(scan(nextKey(), DEE.qrCode)).resolves.toMatchObject({ ok: true, created: true });
  });
});
