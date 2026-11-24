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
import { lockSponsorConsentSubject } from "@/lib/sponsor-consent";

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

/** Resolve a deferred so a transaction can be held open until the test releases it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

describe.runIf(Boolean(POSTGRES_BIN))("booth badge capture locks (PostgreSQL)", () => {
  let directory = "";
  let dataDirectory = "";
  let serverStarted = false;
  let first: PrismaClient;
  let second: PrismaClient;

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
    first = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    second = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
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
    if (dataDirectory && serverStarted) {
      execFileSync(join(POSTGRES_BIN as string, "pg_ctl"), ["-D", dataDirectory, "-m", "fast", "-w", "stop"], {
        stdio: "ignore",
      });
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("makes a withdrawal wait for a capture holding the same subject's lock", async () => {
    const release = gate();
    const order: string[] = [];
    const capture = first.$transaction(async (tx) => {
      await lockSponsorConsentSubject(tx, {
        eventId: "evt-1",
        attendeeEmail: "Ada@Example.com",
        clerkUserId: "user_ada",
      });
      order.push("capture locked");
      await release.wait;
      order.push("capture done");
    });
    await sleep(150);

    const withdrawal = second.$transaction(async (tx) => {
      // Same person, address in different case: the same lock.
      await lockSponsorConsentSubject(tx, {
        eventId: "evt-1",
        attendeeEmail: "ada@example.com",
        clerkUserId: "user_ada",
      });
      order.push("withdrawal locked");
    });
    await sleep(300);
    expect(order).toEqual(["capture locked"]);

    release.open();
    await Promise.all([capture, withdrawal]);
    expect(order).toEqual(["capture locked", "capture done", "withdrawal locked"]);
  });

  it("serializes on the Clerk user id alone when the emails differ", async () => {
    const release = gate();
    const order: string[] = [];
    const capture = first.$transaction(async (tx) => {
      await lockSponsorConsentSubject(tx, {
        eventId: "evt-1",
        attendeeEmail: "ada@example.com",
        clerkUserId: "user_ada",
      });
      order.push("capture locked");
      await release.wait;
      order.push("capture done");
    });
    await sleep(150);
    const withdrawal = second.$transaction(async (tx) => {
      await lockSponsorConsentSubject(tx, {
        eventId: "evt-1",
        attendeeEmail: "ada.lovelace@example.com",
        clerkUserId: "user_ada",
      });
      order.push("withdrawal locked");
    });
    await sleep(300);
    expect(order).toEqual(["capture locked"]);
    release.open();
    await Promise.all([capture, withdrawal]);
    expect(order[2]).toBe("withdrawal locked");
  });

  it("doesn't block a different attendee or a different event", async () => {
    const release = gate();
    const capture = first.$transaction(async (tx) => {
      await lockSponsorConsentSubject(tx, {
        eventId: "evt-1",
        attendeeEmail: "ada@example.com",
        clerkUserId: "user_ada",
      });
      await release.wait;
    });
    await sleep(150);
    const otherAttendee = second.$transaction(async (tx) => {
      await lockSponsorConsentSubject(tx, {
        eventId: "evt-1",
        attendeeEmail: "grace@example.com",
        clerkUserId: "user_grace",
      });
      await lockSponsorConsentSubject(tx, {
        eventId: "evt-2",
        attendeeEmail: "ada@example.com",
        clerkUserId: "user_ada",
      });
      return "done";
    });
    await expect(otherAttendee).resolves.toBe("done");
    release.open();
    await capture;
  });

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
  });

  it("makes a ticket transfer wait until the capture that read the holder commits", async () => {
    const release = gate();
    const order: string[] = [];
    const capture = first.$transaction(async (tx) => {
      const holder = await readBadgeHolderForShare(tx, { registrationId: "reg-1", badgeCode: "badge-1" });
      order.push(`capture read ${holder?.email}`);
      await release.wait;
      order.push("capture done");
    });
    await sleep(150);
    const transfer = second
      .$executeRaw`UPDATE "Registration" SET email = 'grace@example.com', "qrCode" = 'badge-1b' WHERE id = 'reg-1'`
      .then(() => order.push("transfer written"));
    await sleep(300);
    expect(order).toEqual(["capture read ada@example.com"]);

    release.open();
    await Promise.all([capture, transfer]);
    expect(order).toEqual(["capture read ada@example.com", "capture done", "transfer written"]);
    await expect(
      first.$transaction((tx) => readBadgeHolderForShare(tx, { registrationId: "reg-1", badgeCode: "badge-1" }))
    ).resolves.toBeNull();
  });
});
