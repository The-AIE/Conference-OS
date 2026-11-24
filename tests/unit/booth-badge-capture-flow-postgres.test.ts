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

import { BADGE_CONSENT_REQUIRED, captureBoothLead } from "@/lib/booth-lead-capture";
import { hashBoothStaffToken } from "@/lib/booth-staff-tokens";
import {
  buildDefaultSponsorConsentScope,
  lockSponsorConsentForEvent,
  recordSponsorDataSharingConsent,
  withdrawSponsorDataSharingConsent,
} from "@/lib/sponsor-consent";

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

type LockRow = { pid: number; granted: boolean };

/** Advisory-lock rows from pg_locks, for ordering the competing transactions. */
async function advisoryLocks(client: PrismaClient): Promise<LockRow[]> {
  return client.$queryRaw<LockRow[]>`
    SELECT pid, granted FROM pg_locks WHERE locktype = 'advisory' ORDER BY pid`;
}

/** Poll until `predicate` holds for the current advisory locks (fails after 10s). */
async function waitForLocks(
  client: PrismaClient,
  description: string,
  predicate: (rows: LockRow[]) => boolean
): Promise<LockRow[]> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const rows = await advisoryLocks(client);
    if (predicate(rows)) return rows;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${description}: ${JSON.stringify(rows)}`);
    }
    await sleep(20);
  }
}

const waiting = (rows: LockRow[]) => rows.filter((row) => !row.granted);

const RAW_TOKEN = "B".repeat(43);
const DEVICE = "device-fingerprint-flow";
const ADA = {
  email: "ada@example.com",
  clerkUserId: "user_ada",
  qrCode: "badge-ada-0001",
};

describe.runIf(Boolean(POSTGRES_BIN))("booth badge capture flow (PostgreSQL)", () => {
  let directory = "";
  let dataDirectory = "";
  let serverStarted = false;
  let app: PrismaClient;
  let other: PrismaClient;
  let observer: PrismaClient;
  let eventId = "";
  let eventSponsorId = "";
  let tierId = "";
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
    app = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    other = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    observer = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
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
    tierId = tier.id;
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
      const subject = { eventId, attendeeEmail: ADA.email, clerkUserId: ADA.clerkUserId };
      await lockSponsorConsentForEvent(tx, eventId);
      await withdrawSponsorDataSharingConsent(tx, subject);
      [{ pid: withdrawalPid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      locked.open();
      await release.wait;
    });
    await locked.wait;
    const capture = scan(nextKey());
    // The capture's transaction is queued on the lock the withdrawal holds.
    await waitForLocks(observer, "the capture to wait on the withdrawal's lock", (rows) =>
      waiting(rows).some((row) => row.pid !== withdrawalPid)
    );
    release.open();
    await withdrawal;

    await expect(capture).resolves.toEqual({
      ok: false,
      consentRequired: true,
      error: BADGE_CONSENT_REQUIRED,
    });
    expect(await app.lead.count()).toBe(leadsBefore);
    expect(await app.auditLog.count()).toBe(auditsBefore);
  }, 30_000);

  it("returns no contact details when a withdrawal commits between a replay's insert and its consent re-check", async () => {
    await grantConsent();
    const key = nextKey();
    await expect(scan(key)).resolves.toMatchObject({ ok: true, created: true });

    // A third transaction holds the lock so the replay's create transaction
    // queues first and the withdrawal second; PostgreSQL grants waiters in
    // queue order. Every step below waits on pg_locks, not on a timer.
    const subject = { eventId, attendeeEmail: ADA.email, clerkUserId: ADA.clerkUserId };
    const blockerLocked = gate();
    const blockerReleased = gate();
    let blockerPid = 0;
    const blocker = app.$transaction(async (tx) => {
      await lockSponsorConsentForEvent(tx, eventId);
      [{ pid: blockerPid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      blockerLocked.open();
      await blockerReleased.wait;
    });
    await blockerLocked.wait;

    const replay = scan(key);
    const queued = await waitForLocks(observer, "the replay's create transaction to queue", (rows) =>
      waiting(rows).some((row) => row.pid !== blockerPid)
    );
    const replayCreatePid = waiting(queued).find((row) => row.pid !== blockerPid)?.pid as number;

    const withdrawalLocked = gate();
    const withdrawalCommit = gate();
    let withdrawalPid = 0;
    const violationsBefore = leadKeyViolations();
    let violationsWhenWithdrawalLocked = -1;
    const withdrawal = other.$transaction(async (tx) => {
      await lockSponsorConsentForEvent(tx, eventId);
      [{ pid: withdrawalPid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      // By the time the withdrawal holds the lock, the replay's create
      // transaction has already run with consent active and hit the key.
      violationsWhenWithdrawalLocked = leadKeyViolations();
      const { withdrawnCount } = await withdrawSponsorDataSharingConsent(tx, subject);
      expect(withdrawnCount).toBeGreaterThan(0);
      withdrawalLocked.open();
      await withdrawalCommit.wait;
    });
    await waitForLocks(observer, "the withdrawal to queue behind the replay", (rows) =>
      waiting(rows).length >= 2
    );

    // Release the blocker: the replay's create transaction gets the lock,
    // sees consent still active, hits the unique key and rolls back; then
    // the withdrawal gets the lock and withdraws, uncommitted.
    blockerReleased.open();
    await blocker;
    await withdrawalLocked.wait;
    expect(violationsWhenWithdrawalLocked).toBe(violationsBefore + 1);

    // The replay's consent re-check is now queued on the withdrawal's lock.
    await waitForLocks(observer, "the replay's re-check to wait on the withdrawal", (rows) =>
      rows.some((row) => row.granted && row.pid === withdrawalPid) &&
      waiting(rows).some((row) => row.pid !== withdrawalPid)
    );
    let settled = false;
    void replay.then(() => {
      settled = true;
    });
    await sleep(100);
    expect(settled).toBe(false);
    expect(replayCreatePid).toBeGreaterThan(0);

    withdrawalCommit.open();
    await withdrawal;

    const result = await replay;
    expect(result).toMatchObject({
      ok: true,
      created: false,
      lead: { firstName: null, lastName: null, email: null, companyName: null, jobTitle: null },
    });
    expect(JSON.stringify(result)).not.toMatch(/Ada|Lovelace|example\.com/i);
    expect(await app.lead.count({ where: { capturedByTokenId: tokenId, idempotencyKey: key } })).toBe(1);
  }, 30_000);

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

  it("shares nothing with a sponsor whose tier the latest grant doesn't cover", async () => {
    const grant = (sponsorTierIds: string[]) =>
      recordSponsorDataSharingConsent(app, {
        eventId,
        attendeeEmail: ADA.email,
        clerkUserId: ADA.clerkUserId,
        granted: true,
        eventName: "Flow Conf",
        scope: buildDefaultSponsorConsentScope({ sponsorTierIds }),
      });
    await grant(["tier-from-another-sponsor"]);
    const leadsBefore = await app.lead.count();

    await expect(scan(nextKey())).resolves.toEqual({
      ok: false,
      consentRequired: true,
      error: BADGE_CONSENT_REQUIRED,
    });
    expect(await app.lead.count()).toBe(leadsBefore);

    await grant([tierId]);
    await expect(scan(nextKey())).resolves.toMatchObject({ ok: true, created: true, lead: { email: ADA.email } });
  });

  it("serializes a capture and a withdrawal that reach one grant through different identifiers", async () => {
    // The grant has an old address and Ada's Clerk id. The badge scanned is an
    // older registration with that address and no Clerk id; the withdrawal
    // comes from her current address and Clerk id. They share no identifier,
    // yet both match the same grant, so they must still take the same lock.
    const OLD = { email: "ada.old@example.com", qrCode: "badge-ada-old-0001" };
    await app.registration.create({
      data: {
        eventId,
        ticketTypeId,
        firstName: "Ada",
        lastName: "Lovelace",
        email: OLD.email,
        clerkUserId: null,
        qrCode: OLD.qrCode,
        status: "CONFIRMED",
      },
    });
    await recordSponsorDataSharingConsent(app, {
      eventId,
      attendeeEmail: OLD.email,
      clerkUserId: ADA.clerkUserId,
      granted: true,
      eventName: "Flow Conf",
    });
    const leadsBefore = await app.lead.count();

    const locked = gate();
    const release = gate();
    let withdrawalPid = 0;
    const withdrawal = other.$transaction(async (tx) => {
      await lockSponsorConsentForEvent(tx, eventId);
      const { withdrawnCount } = await withdrawSponsorDataSharingConsent(tx, {
        eventId,
        attendeeEmail: ADA.email,
        clerkUserId: ADA.clerkUserId,
      });
      expect(withdrawnCount).toBeGreaterThan(0);
      [{ pid: withdrawalPid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      locked.open();
      await release.wait;
    });
    let capture: Promise<unknown> | null = null;
    try {
      await locked.wait;
      capture = scan(nextKey(), OLD.qrCode);
      await waitForLocks(observer, "the capture to wait on the withdrawal's lock", (rows) =>
        waiting(rows).some((row) => row.pid !== withdrawalPid)
      );
    } finally {
      release.open();
      await withdrawal;
    }

    await expect(capture).resolves.toEqual({
      ok: false,
      consentRequired: true,
      error: BADGE_CONSENT_REQUIRED,
    });
    expect(await app.lead.count()).toBe(leadsBefore);
  }, 30_000);
});
