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
import { existsSync, readdirSync } from "node:fs";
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
  lockSponsorConsentSubject,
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
  let eventId = "";
  let eventSponsorId = "";
  let tokenId = "";
  let keyCounter = 0;
  const originalKey = process.env.SECRETS_ENCRYPTION_KEY;
  const originalPlaintext = process.env.ALLOW_PLAINTEXT_PII_DEV;

  const nextKey = () => `00000000-0000-4000-8000-${String(++keyCounter).padStart(12, "0")}`;
  const scan = (idempotencyKey: string) =>
    captureBoothLead({
      rawToken: RAW_TOKEN,
      deviceFingerprint: DEVICE,
      idempotencyKey,
      badgeCode: ADA.qrCode,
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
    const withdrawal = other.$transaction(async (tx) => {
      const subject = { eventId, attendeeEmail: ADA.email, clerkUserId: ADA.clerkUserId };
      await lockSponsorConsentSubject(tx, subject);
      await withdrawSponsorDataSharingConsent(tx, subject);
      await release.wait;
    });
    await sleep(200);
    const capture = scan(nextKey());
    await sleep(300);
    release.open();
    await withdrawal;

    await expect(capture).resolves.toEqual({
      ok: false,
      consentRequired: true,
      error: BADGE_CONSENT_REQUIRED,
    });
    expect(await app.lead.count()).toBe(leadsBefore);
    expect(await app.auditLog.count()).toBe(auditsBefore);
  });

  it("returns no contact details when a withdrawal commits between a replay's insert and its consent re-check", async () => {
    await grantConsent();
    const key = nextKey();
    await expect(scan(key)).resolves.toMatchObject({ ok: true, created: true });

    // A third transaction holds the lock so the replay's create transaction
    // queues first and the withdrawal second; waiters are granted in order.
    const subject = { eventId, attendeeEmail: ADA.email, clerkUserId: ADA.clerkUserId };
    const blockerReleased = gate();
    const blocker = app.$transaction(async (tx) => {
      await lockSponsorConsentSubject(tx, subject);
      await blockerReleased.wait;
    });
    await sleep(200);
    const replay = scan(key);
    await sleep(300);
    const withdrawalCommit = gate();
    const withdrawal = other.$transaction(async (tx) => {
      await lockSponsorConsentSubject(tx, subject);
      await withdrawSponsorDataSharingConsent(tx, subject);
      await withdrawalCommit.wait;
    });
    await sleep(300);
    // Replay's create transaction runs (consent still active), hits the
    // unique key and releases the lock; the withdrawal takes it next and
    // holds it while the replay's re-check waits.
    blockerReleased.open();
    await blocker;
    await sleep(500);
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
  });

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
});
