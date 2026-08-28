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
  buildCrmPeopleSourceQuery,
  queryCrmPeopleCandidates,
  type CrmPeopleSourceLoader,
} from "@/lib/crm/people-query";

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
  "CRM event membership PostgreSQL contract (#1659)",
  () => {
    let directory = "";
    let dataDirectory = "";
    let serverStarted = false;
    let client: PrismaClient;

    const postgresLoader: CrmPeopleSourceLoader = async (source, input) =>
      client.$queryRaw(buildCrmPeopleSourceQuery(source, input));

    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), "cos-crm-event-scope-"));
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
          'REGISTRATION', 'SPEAKER', 'SPONSOR_CONTACT', 'EVENT_SPONSOR',
          'VENDOR', 'VOLUNTEER', 'PARTNER'
        )`,
        `CREATE TABLE "CrmContact" (
          id text PRIMARY KEY,
          "organizationId" text NOT NULL,
          email text NOT NULL,
          "firstName" text,
          "lastName" text,
          "companyName" text,
          "isProspect" boolean NOT NULL DEFAULT false,
          tags text[] NOT NULL DEFAULT '{}',
          "roleHints" text[] NOT NULL DEFAULT '{}'
        )`,
        `CREATE TABLE "CrmContactLink" (
          id text PRIMARY KEY,
          "contactId" text NOT NULL,
          "eventId" text,
          "subjectKind" "CrmSubjectKind" NOT NULL,
          "subjectKindKey" text,
          "subjectId" text NOT NULL,
          "createdAt" timestamp(3) NOT NULL DEFAULT now(),
          FOREIGN KEY ("contactId") REFERENCES "CrmContact"(id) ON DELETE CASCADE
        )`,
        `CREATE TABLE "CrmTag" (
          id text PRIMARY KEY,
          name text NOT NULL
        )`,
        `CREATE TABLE "CrmTagAssignment" (
          "eventId" text NOT NULL,
          "subjectKind" "CrmSubjectKind" NOT NULL,
          "subjectId" text NOT NULL,
          "tagId" text NOT NULL
        )`,
      ]) {
        await client.$executeRawUnsafe(statement);
      }

      const contacts = [
        ["contact-a-1", "Authorized", "One", "a1@example.com"],
        ["contact-a-2", "Authorized", "Two", "a2@example.com"],
        ["contact-a-3", "Authorized", "Three", "a3@example.com"],
        ["contact-a-4", "Authorized", "Four", "a4@example.com"],
        ...Array.from({ length: 40 }, (_, index) => [
          `contact-b-${String(index).padStart(2, "0")}`,
          "Foreign",
          String(index).padStart(2, "0"),
          `foreign-${index}@example.com`,
        ]),
        ["contact-null", "Null", "Event", "null-event@example.com"],
      ];
      for (const [id, firstName, lastName, email] of contacts) {
        await client.$executeRawUnsafe(
          `INSERT INTO "CrmContact"
            (id, "organizationId", email, "firstName", "lastName", "isProspect")
           VALUES ($1, 'org-1', $2, $3, $4, true)`,
          id,
          email,
          firstName,
          lastName,
        );
      }
      for (const id of contacts.map(([contactId]) => contactId)) {
        const eventId = id.startsWith("contact-a-")
          ? "event-a"
          : id === "contact-null"
            ? null
            : "event-b";
        await client.$executeRawUnsafe(
          `INSERT INTO "CrmContactLink"
            (id, "contactId", "eventId", "subjectKind", "subjectId")
           VALUES ($1, $2, $3, 'PARTNER', $4)`,
          `link-${id}`,
          id,
          eventId,
          `partner-${id}`,
        );
      }
    }, 30_000);

    afterAll(async () => {
      await client?.$disconnect();
      if (dataDirectory && serverStarted) {
        execFileSync(
          join(POSTGRES_BIN as string, "pg_ctl"),
          ["-D", dataDirectory, "-m", "fast", "-w", "stop"],
          { stdio: "ignore" },
        );
      }
      if (directory) await rm(directory, { recursive: true, force: true });
    }, 30_000);

    it("keeps mixed-event pages full and stable with strict SQL membership", async () => {
      const seen: string[] = [];
      const pageSizes: number[] = [];
      let cursor: string | null = null;
      do {
        const result = await queryCrmPeopleCandidates(
          {
            eventId: "event-a",
            organizationId: "org-1",
            q: "",
            cursor,
            pageSize: 2,
            includeOrganizationProspects: false,
            kind: "PARTNER",
          },
          postgresLoader,
        );
        pageSizes.push(result.candidates.length);
        for (const candidate of result.candidates) {
          expect(candidate.contactId).toMatch(/^contact-a-/);
          expect(seen).not.toContain(candidate.contactId);
          seen.push(candidate.contactId as string);
        }
        cursor = result.nextCursor;
      } while (cursor);

      expect(seen.sort()).toEqual([
        "contact-a-1",
        "contact-a-2",
        "contact-a-3",
        "contact-a-4",
      ]);
      expect(pageSizes).toEqual([2, 2]);

      await expect(
        queryCrmPeopleCandidates(
          {
            eventId: "event-a",
            organizationId: "org-1",
            cursor: null,
            pageSize: 1,
            includeOrganizationProspects: false,
            kind: "PARTNER",
            q: "foreign-0@example.com",
          },
          postgresLoader,
        ),
      ).resolves.toMatchObject({ candidates: [], nextCursor: null });
      await expect(
        queryCrmPeopleCandidates(
          {
            eventId: "event-a",
            organizationId: "org-1",
            cursor: null,
            pageSize: 50,
            includeOrganizationProspects: false,
            kind: "PARTNER",
            q: "null-event@example.com",
          },
          postgresLoader,
        ),
      ).resolves.toMatchObject({ candidates: [], nextCursor: null });
    });

    it("preserves the default organization-wide prospect path", async () => {
      const result = await queryCrmPeopleCandidates(
        {
          eventId: "event-a",
          organizationId: "org-1",
          cursor: null,
          pageSize: 50,
          includeOrganizationProspects: true,
          kind: "PARTNER",
          q: "foreign-0@example.com",
        },
        postgresLoader,
      );
      expect(result.candidates).toEqual([
        expect.objectContaining({
          contactId: "contact-b-00",
          email: "foreign-0@example.com",
        }),
      ]);
    });
  },
);
