/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildUnqualifiedSponsorCasesQuery,
  type UnqualifiedSponsorCaseRow,
} from "@/lib/crm/sponsorship-workspace-read";

function postgresBinDir(): string | null {
  try {
    const directory = execFileSync("pg_config", ["--bindir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return existsSync(join(directory, "initdb")) &&
      existsSync(join(directory, "pg_ctl"))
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

describe.runIf(Boolean(POSTGRES_BIN))(
  "CRM sponsorship workspace PostgreSQL resolution contract (#1694)",
  () => {
    let directory = "";
    let dataDirectory = "";
    let serverStarted = false;
    let client: PrismaClient;

    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), "cos-crm-sponsor-workspace-"));
      dataDirectory = join(directory, "data");
      const port = await availablePort();
      execFileSync(
        join(POSTGRES_BIN as string, "initdb"),
        [
          "-D",
          dataDirectory,
          "--auth=trust",
          "--username=postgres",
          "--encoding=UTF8",
          "--no-locale",
        ],
        { stdio: "ignore" },
      );
      const postgresLog = join(directory, "postgres.log");
      try {
        execFileSync(
          join(POSTGRES_BIN as string, "pg_ctl"),
          [
            "-D",
            dataDirectory,
            "-l",
            postgresLog,
            "-o",
            `-F -p ${port} -h 127.0.0.1 -k ${directory}`,
            "-w",
            "start",
          ],
          { stdio: "ignore" },
        );
        serverStarted = true;
      } catch (error) {
        const log = await readFile(postgresLog, "utf8").catch(
          () => "PostgreSQL did not produce a startup log.",
        );
        throw new Error(`PostgreSQL test server failed to start:\n${log}`, {
          cause: error,
        });
      }

      client = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres`,
        }),
      });

      for (const statement of [
        `CREATE TYPE "CrmSubjectKind" AS ENUM (
          'REGISTRATION', 'SPONSOR_CONTACT', 'EVENT_SPONSOR'
        )`,
        `CREATE TYPE "SupportCaseStatus" AS ENUM ('OPEN', 'PENDING')`,
        `CREATE TYPE "SupportCasePriority" AS ENUM ('NORMAL', 'HIGH')`,
        `CREATE TABLE "SupportQueue" (
          id text PRIMARY KEY,
          "eventId" text NOT NULL,
          slug text NOT NULL
        )`,
        `CREATE TABLE "SupportCase" (
          id text PRIMARY KEY,
          "eventId" text NOT NULL,
          "queueId" text NOT NULL,
          number integer NOT NULL,
          status "SupportCaseStatus" NOT NULL,
          priority "SupportCasePriority" NOT NULL,
          subject text NOT NULL,
          "fromEmail" text NOT NULL,
          "fromName" text,
          "subjectKind" "CrmSubjectKind",
          "subjectKindKey" text,
          "subjectId" text,
          "updatedAt" timestamp(3) NOT NULL
        )`,
        `CREATE TABLE "CrmContact" (
          id text PRIMARY KEY,
          "organizationId" text NOT NULL,
          email text NOT NULL
        )`,
        `CREATE TABLE "CrmContactLink" (
          id text PRIMARY KEY,
          "contactId" text NOT NULL,
          "eventId" text,
          "subjectKind" "CrmSubjectKind" NOT NULL,
          "subjectKindKey" text,
          "subjectId" text NOT NULL
        )`,
        `CREATE TABLE "EventSponsor" (
          id text PRIMARY KEY,
          "eventId" text NOT NULL,
          "sponsorId" text NOT NULL
        )`,
        `INSERT INTO "SupportQueue" (id, "eventId", slug) VALUES
          ('queue-sponsors', 'event-1', 'sponsors'),
          ('queue-general', 'event-1', 'general'),
          ('queue-other', 'event-2', 'sponsors')`,
        `INSERT INTO "EventSponsor" (id, "eventId", "sponsorId") VALUES
          ('deal-1', 'event-1', 'sponsor-1'),
          ('deal-2', 'event-1', 'sponsor-many'),
          ('deal-3', 'event-1', 'sponsor-many'),
          ('deal-other', 'event-2', 'sponsor-other')`,
        `INSERT INTO "CrmContact" (id, "organizationId", email) VALUES
          ('contact-unique', 'org-1', 'unique@example.test'),
          ('contact-ambiguous', 'org-1', 'ambiguous@example.test'),
          ('contact-conflict', 'org-1', 'conflict@example.test'),
          ('contact-cross', 'org-1', 'cross@example.test'),
          ('contact-other-org', 'org-2', 'unique@example.test')`,
        `INSERT INTO "CrmContactLink"
          (id, "contactId", "eventId", "subjectKind", "subjectKindKey", "subjectId")
          VALUES
          ('link-unique', 'contact-unique', 'event-1', 'EVENT_SPONSOR', 'event_sponsor', 'deal-1'),
          ('link-ambiguous-1', 'contact-ambiguous', 'event-1', 'EVENT_SPONSOR', 'event_sponsor', 'deal-1'),
          ('link-ambiguous-2', 'contact-ambiguous', 'event-1', 'EVENT_SPONSOR', 'event_sponsor', 'deal-2'),
          ('link-conflict', 'contact-conflict', 'event-1', 'EVENT_SPONSOR', 'event_sponsor', 'deal-2'),
          ('link-cross', 'contact-cross', 'event-2', 'EVENT_SPONSOR', 'event_sponsor', 'deal-other'),
          ('link-other-org', 'contact-other-org', 'event-1', 'EVENT_SPONSOR', 'event_sponsor', 'deal-2')`,
        `INSERT INTO "SupportCase"
          (id, "eventId", "queueId", number, status, priority, subject,
           "fromEmail", "fromName", "subjectKind", "subjectKindKey",
           "subjectId", "updatedAt")
          VALUES
          ('case-01', 'event-1', 'queue-sponsors', 1, 'OPEN', 'HIGH', 'Direct valid',
           'missing@example.test', 'One', 'EVENT_SPONSOR', NULL, 'deal-1', '2026-08-29 12:00:01'),
          ('case-02', 'event-1', 'queue-sponsors', 2, 'OPEN', 'HIGH', 'Direct cross-event',
           'unique@example.test', 'Two', 'EVENT_SPONSOR', NULL, 'deal-other', '2026-08-29 12:00:02'),
          ('case-03', 'event-1', 'queue-sponsors', 3, 'OPEN', 'HIGH', 'Sponsor unique',
           'missing@example.test', 'Three', 'SPONSOR_CONTACT', NULL, 'sponsor-1', '2026-08-29 12:00:03'),
          ('case-04', 'event-1', 'queue-sponsors', 4, 'OPEN', 'HIGH', 'Sponsor ambiguous',
           'missing@example.test', 'Four', 'SPONSOR_CONTACT', NULL, 'sponsor-many', '2026-08-29 12:00:04'),
          ('case-05', 'event-1', 'queue-sponsors', 5, 'OPEN', 'HIGH', 'Sponsor conflict',
           'conflict@example.test', 'Five', 'SPONSOR_CONTACT', NULL, 'sponsor-1', '2026-08-29 12:00:05'),
          ('case-06', 'event-1', 'queue-sponsors', 6, 'OPEN', 'HIGH', 'Sender unique',
           'unique@example.test', 'Six', NULL, NULL, NULL, '2026-08-29 12:00:06'),
          ('case-07', 'event-1', 'queue-sponsors', 7, 'OPEN', 'HIGH', 'Sender ambiguous',
           'ambiguous@example.test', 'Seven', NULL, NULL, NULL, '2026-08-29 12:00:07'),
          ('case-08', 'event-1', 'queue-sponsors', 8, 'OPEN', 'HIGH', 'Sender absent',
           'missing@example.test', 'Eight', NULL, NULL, NULL, '2026-08-29 12:00:08'),
          ('case-09', 'event-1', 'queue-general', 9, 'OPEN', 'HIGH', 'General unrelated',
           'missing@example.test', 'Nine', NULL, NULL, NULL, '2026-08-29 12:00:09'),
          ('case-10', 'event-1', 'queue-general', 10, 'OPEN', 'HIGH', 'General explicit invalid',
           'missing@example.test', 'Ten', 'EVENT_SPONSOR', NULL, 'deal-other', '2026-08-29 12:00:10'),
          ('case-11', 'event-2', 'queue-other', 11, 'OPEN', 'HIGH', 'Other event',
           'missing@example.test', 'Eleven', NULL, NULL, NULL, '2026-08-29 12:00:11'),
          ('case-12', 'event-1', 'queue-sponsors', 12, 'OPEN', 'HIGH', 'Key wins',
           'unique@example.test', 'Twelve', 'EVENT_SPONSOR', 'registration', 'deal-other', '2026-08-29 12:00:12'),
          ('case-13', 'event-1', 'queue-sponsors', 13, 'OPEN', 'HIGH', 'Legacy fallback',
           'missing@example.test', 'Thirteen', 'EVENT_SPONSOR', 'invalid-key', 'deal-1', '2026-08-29 12:00:13'),
          ('case-14', 'event-1', 'queue-sponsors', 14, 'OPEN', 'HIGH', 'Sponsor absent',
           'missing@example.test', 'Fourteen', 'SPONSOR_CONTACT', NULL, 'sponsor-none', '2026-08-29 12:00:14'),
          ('case-15', 'event-1', 'queue-sponsors', 15, 'OPEN', 'HIGH', 'Cross sender',
           'cross@example.test', 'Fifteen', NULL, NULL, NULL, '2026-08-29 12:00:15'),
          ('case-16', 'event-1', 'queue-sponsors', 16, 'OPEN', 'HIGH', 'Sponsor same sender',
           'unique@example.test', 'Sixteen', 'SPONSOR_CONTACT', NULL, 'sponsor-1', '2026-08-29 12:00:16')`,
      ]) {
        await client.$executeRawUnsafe(statement);
      }
    }, 30_000);

    afterAll(async () => {
      await client?.$disconnect();
      if (serverStarted) {
        execFileSync(
          join(POSTGRES_BIN as string, "pg_ctl"),
          ["-D", dataDirectory, "-m", "fast", "-w", "stop"],
          { stdio: "ignore" },
        );
      }
      if (directory) await rm(directory, { recursive: true, force: true });
    });

    it("matches exact explicit, sender, ambiguity, event, queue, and transition-key rules", async () => {
      const rows = await client.$queryRaw<UnqualifiedSponsorCaseRow[]>(
        buildUnqualifiedSponsorCasesQuery({
          eventId: "event-1",
          organizationId: "org-1",
          pageSize: 50,
          cursor: null,
        }),
      );

      expect(rows.map((row) => [row.id, row.resolution])).toEqual([
        ["case-15", "no_sender_match"],
        ["case-14", "no_current_event_deal"],
        ["case-10", "invalid_explicit_subject"],
        ["case-08", "no_sender_match"],
        ["case-07", "ambiguous_sender_matches"],
        ["case-05", "conflicting_sender_link"],
        ["case-04", "ambiguous_current_event_deals"],
        ["case-02", "invalid_explicit_subject"],
      ]);
      expect(rows[0]).toMatchObject({
        number: 15,
        priority: "HIGH",
        queue: { slug: "sponsors" },
      });
      expect(rows.map((row) => row.id)).not.toEqual(
        expect.arrayContaining([
          "case-01",
          "case-03",
          "case-06",
          "case-09",
          "case-11",
          "case-12",
          "case-13",
          "case-16",
        ]),
      );
    });

    it("applies the unlinked filter before the lookahead and tuple cursor", async () => {
      const first = await client.$queryRaw<UnqualifiedSponsorCaseRow[]>(
        buildUnqualifiedSponsorCasesQuery({
          eventId: "event-1",
          organizationId: "org-1",
          pageSize: 2,
          cursor: null,
        }),
      );
      expect(first.map((row) => row.id)).toEqual([
        "case-15",
        "case-14",
        "case-10",
      ]);

      const second = await client.$queryRaw<UnqualifiedSponsorCaseRow[]>(
        buildUnqualifiedSponsorCasesQuery({
          eventId: "event-1",
          organizationId: "org-1",
          pageSize: 2,
          cursor: {
            updatedAt: first[1].updatedAt.toISOString(),
            id: first[1].id,
          },
        }),
      );
      expect(second.map((row) => row.id)).toEqual([
        "case-10",
        "case-08",
        "case-07",
      ]);
    });
  },
);
