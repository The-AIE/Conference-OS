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
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  buildCrmPeopleHydrationQuery,
  buildCrmPeopleSourceQuery,
  decodeCrmPeopleCursor,
  hydrateCrmPeopleCandidates,
  queryCrmPeopleCandidates,
  type CrmPeopleCandidate,
  type CrmPeopleHydration,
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
  "CRM people PostgreSQL query contract (#1611)",
  () => {
    let directory = "";
    let dataDirectory = "";
    let serverStarted = false;
    let client: PrismaClient;

    const execute = async (sql: string) => {
      await client.$executeRawUnsafe(sql);
    };

    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), "cos-crm-people-"));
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

      const tables = [
        `CREATE TABLE "CrmContact" (
          id text PRIMARY KEY,
          "organizationId" text NOT NULL,
          email text,
          "firstName" text,
          "lastName" text,
          "companyName" text,
          "isProspect" boolean NOT NULL DEFAULT false,
          tags text[] NOT NULL DEFAULT '{}',
          "roleHints" text[] NOT NULL DEFAULT '{}'
        )`,
        `CREATE TABLE "CrmContactLink" (
          "contactId" text NOT NULL,
          "eventId" text,
          "subjectKind" text NOT NULL,
          "subjectId" text NOT NULL
        )`,
        `CREATE TABLE "Registration" (
          id text PRIMARY KEY,
          "eventId" text NOT NULL,
          email text,
          "firstName" text,
          "lastName" text,
          organization text
        )`,
        `CREATE TABLE "CfpSubmission" (
          id text PRIMARY KEY,
          "eventId" text NOT NULL,
          status text NOT NULL,
          email text,
          "firstName" text,
          "lastName" text,
          organization text
        )`,
        `CREATE TABLE "EventSponsor" (
          "eventId" text NOT NULL,
          "sponsorId" text NOT NULL
        )`,
        `CREATE TABLE "Sponsor" (
          id text PRIMARY KEY,
          "contactEmail" text,
          "contactName" text,
          "companyName" text
        )`,
        `CREATE TABLE "OrgPartnerContact" (
          "sponsorId" text NOT NULL,
          "isPrimary" boolean NOT NULL DEFAULT false,
          "createdAt" timestamp NOT NULL DEFAULT now(),
          name text,
          email text
        )`,
        `CREATE TABLE "Vendor" (
          id text PRIMARY KEY,
          "eventId" text NOT NULL,
          "contactEmail" text,
          "contactName" text,
          name text
        )`,
        `CREATE TABLE "VolunteerSignup" (
          id text PRIMARY KEY,
          "eventId" text NOT NULL,
          email text,
          name text
        )`,
        `CREATE TABLE "CrmTag" (id text PRIMARY KEY, name text NOT NULL)`,
        `CREATE TABLE "CrmTagAssignment" (
          "eventId" text NOT NULL,
          "subjectKind" text NOT NULL,
          "subjectId" text NOT NULL,
          "tagId" text NOT NULL
        )`,
        `CREATE TABLE "CrmTask" (
          id text PRIMARY KEY,
          "eventId" text NOT NULL,
          "subjectKind" text NOT NULL,
          "subjectId" text NOT NULL,
          "completedAt" timestamp
        )`,
      ];
      for (const table of tables) await execute(table);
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

    beforeEach(async () => {
      await execute(`TRUNCATE
        "CrmContact", "CrmContactLink", "Registration", "CfpSubmission",
        "EventSponsor", "Sponsor", "OrgPartnerContact", "Vendor",
        "VolunteerSignup", "CrmTag", "CrmTagAssignment", "CrmTask"`);
    });

    function postgresLoader(): CrmPeopleSourceLoader {
      return async (source, input) =>
        client.$queryRaw<CrmPeopleCandidate[]>(
          buildCrmPeopleSourceQuery(source, input),
        );
    }

    it("enforces contact/cross-source precedence without event or org leakage", async () => {
      await execute(`INSERT INTO "CrmContact"
        (id, "organizationId", email, "firstName", "lastName") VALUES
        ('contact-a', 'org-a', 'winner@example.com', 'Ada', 'Contact'),
        ('contact-linked', 'org-a', NULL, 'Linked', 'Contact'),
        ('contact-cross-event', 'org-a', NULL, 'Cross', 'Event'),
        ('contact-org-b', 'org-b', 'other-org@example.com', 'Other', 'Org'),
        ('contact-event-b', 'org-a', 'event-b@example.com', 'Wrong', 'Event')`);
      await execute(`INSERT INTO "CrmContactLink"
        ("contactId", "eventId", "subjectKind", "subjectId") VALUES
        ('contact-a', 'event-a', 'REGISTRATION', 'reg-linked'),
        ('contact-linked', 'event-a', 'PARTNER', 'partner-linked'),
        ('contact-linked', 'event-a', 'VENDOR', 'vendor-linked'),
        ('contact-cross-event', 'event-a', 'PARTNER', 'partner-cross'),
        ('contact-cross-event', 'event-b', 'VENDOR', 'vendor-cross'),
        ('contact-org-b', 'event-a', 'PARTNER', 'partner-org-b'),
        ('contact-event-b', 'event-b', 'PARTNER', 'partner-event-b')`);
      await execute(`INSERT INTO "Registration"
        (id, "eventId", email, "firstName", "lastName", organization) VALUES
        ('reg-linked', 'event-a', 'winner@example.com', 'Ada', 'Registration', 'A'),
        ('reg-collision', 'event-a', 'winner@example.com', 'Duplicate', 'Email', 'A'),
        ('reg-legacy', 'event-a', 'legacy@example.com', 'Legacy', 'Winner', 'A'),
        ('reg-null', 'event-a', NULL, 'Null', 'Registration', 'A'),
        ('reg-event-b', 'event-b', 'foreign@example.com', 'Foreign', 'Event', 'B')`);
      await execute(`INSERT INTO "CfpSubmission"
        (id, "eventId", status, email, "firstName", "lastName", organization) VALUES
        ('speaker-legacy', 'event-a', 'ACCEPTED', 'legacy@example.com', 'Legacy', 'Speaker', 'A'),
        ('speaker-null', 'event-a', 'CONFIRMED', NULL, 'Null', 'Speaker', 'A'),
        ('speaker-rejected', 'event-a', 'REJECTED', 'rejected@example.com', 'No', 'Show', 'A')`);
      await execute(`INSERT INTO "Vendor"
        (id, "eventId", "contactEmail", "contactName", name) VALUES
        ('vendor-linked', 'event-a', NULL, 'Linked Vendor', 'Linked Co'),
        ('vendor-cross', 'event-a', NULL, 'Cross Vendor', 'Cross Co'),
        ('vendor-org-b-email', 'event-a', 'other-org@example.com', 'Org B Email', 'Allowed Co')`);

      const page = await queryCrmPeopleCandidates(
        {
          eventId: "event-a",
          organizationId: "org-a",
          q: "",
          kind: null,
          cursor: null,
          pageSize: 100,
          includeOrganizationProspects: true,
        },
        postgresLoader(),
      );
      const keys = page.candidates.map((candidate) => candidate.sourceKey);

      expect(keys).toContain("contact:contact-a");
      expect(keys).toContain("contact:contact-linked");
      expect(keys).toContain("contact:contact-cross-event");
      expect(keys).not.toContain("contact:contact-org-b");
      expect(keys).not.toContain("contact:contact-event-b");
      expect(keys).not.toContain("registration:reg-linked");
      expect(keys).not.toContain("registration:reg-collision");
      expect(keys).toContain("registration:reg-legacy");
      expect(keys).not.toContain("speaker:speaker-legacy");
      expect(keys).toContain("registration:reg-null");
      expect(keys).toContain("speaker:speaker-null");
      expect(keys).not.toContain("speaker:speaker-rejected");
      expect(keys).not.toContain("vendor:vendor-linked");
      expect(keys).toContain("vendor:vendor-cross");
      expect(keys).toContain("vendor:vendor-org-b-email");
      expect(keys).not.toContain("registration:reg-event-b");
    }, 30_000);

    it("keeps q/kind, tags, tasks, and EVENT_SPONSOR data event-correct", async () => {
      await execute(`INSERT INTO "CrmContact"
        (id, "organizationId", email, "firstName", "lastName") VALUES
        ('contact-a', 'org-a', 'ada@example.com', 'Ada', 'Lovelace')`);
      await execute(`INSERT INTO "CrmContactLink"
        ("contactId", "eventId", "subjectKind", "subjectId") VALUES
        ('contact-a', 'event-a', 'REGISTRATION', 'reg-a'),
        ('contact-a', 'event-a', 'SPEAKER', 'speaker-a'),
        ('contact-a', 'event-a', 'EVENT_SPONSOR', 'event-sponsor-a')`);
      await execute(`INSERT INTO "Registration"
        (id, "eventId", email, "firstName", "lastName", organization) VALUES
        ('reg-a', 'event-a', 'ada@example.com', 'Ada', 'Registration', 'A'),
        ('reg-01', 'event-a', 'one@example.com', 'Alpha', 'One', 'A'),
        ('reg-02', 'event-a', 'two@example.com', 'Alpha', 'Two', 'A'),
        ('reg-needle', 'event-a', 'needle@example.com', 'Zulu', 'Needle', 'A')`);
      await execute(`INSERT INTO "CfpSubmission"
        (id, "eventId", status, email, "firstName", "lastName", organization) VALUES
        ('speaker-a', 'event-a', 'ACCEPTED', 'ada@example.com', 'Ada', 'Speaker', 'A')`);
      await execute(`INSERT INTO "CrmTag" (id, name) VALUES
        ('tag-visible', 'Visible VIP'),
        ('tag-hidden', 'Hidden Sponsor Secret'),
        ('tag-foreign', 'Foreign Secret')`);
      await execute(`INSERT INTO "CrmTagAssignment"
        ("eventId", "subjectKind", "subjectId", "tagId") VALUES
        ('event-a', 'REGISTRATION', 'reg-a', 'tag-visible'),
        ('event-a', 'EVENT_SPONSOR', 'event-sponsor-a', 'tag-hidden'),
        ('event-b', 'REGISTRATION', 'reg-a', 'tag-foreign')`);
      await execute(`INSERT INTO "CrmTask"
        (id, "eventId", "subjectKind", "subjectId", "completedAt") VALUES
        ('task-open', 'event-a', 'REGISTRATION', 'reg-a', NULL),
        ('task-closed', 'event-a', 'REGISTRATION', 'reg-a', now()),
        ('task-foreign', 'event-b', 'REGISTRATION', 'reg-a', NULL)`);

      const visible = await queryCrmPeopleCandidates(
        {
          eventId: "event-a",
          organizationId: "org-a",
          q: "Visible VIP",
          kind: "REGISTRATION",
          cursor: null,
          pageSize: 1,
          includeOrganizationProspects: true,
        },
        postgresLoader(),
      );
      expect(
        visible.candidates.map((candidate) => candidate.sourceKey),
      ).toEqual(["contact:contact-a"]);

      const hidden = await queryCrmPeopleCandidates(
        {
          eventId: "event-a",
          organizationId: "org-a",
          q: "Hidden Sponsor Secret",
          kind: null,
          cursor: null,
          pageSize: 10,
          includeOrganizationProspects: true,
        },
        postgresLoader(),
      );
      expect(hidden.candidates).toEqual([]);

      const beyondFirstRows = await queryCrmPeopleCandidates(
        {
          eventId: "event-a",
          organizationId: null,
          q: "Needle",
          kind: "REGISTRATION",
          cursor: null,
          pageSize: 1,
          includeOrganizationProspects: true,
        },
        postgresLoader(),
      );
      expect(
        beyondFirstRows.candidates.map((candidate) => candidate.sourceKey),
      ).toEqual(["registration:reg-needle"]);

      const hydration = await hydrateCrmPeopleCandidates(
        "event-a",
        visible.candidates,
        async (eventId, candidates) =>
          client.$queryRaw<CrmPeopleHydration[]>(
            buildCrmPeopleHydrationQuery(eventId, candidates),
          ),
      );
      const row = hydration.get("contact:contact-a");
      expect(row).toMatchObject({
        kinds: ["REGISTRATION", "SPEAKER"],
        roles: ["Attendee", "Speaker"],
        assignedTags: ["Visible VIP"],
        openTaskCount: 1,
        primaryKind: "REGISTRATION",
        primaryId: "reg-a",
      });
    }, 30_000);

    it.each([
      ["CJK", "界"],
      ["astral emoji", "😀"],
    ])(
      "advances to the second PostgreSQL page for 200-code-point %s names",
      async (_label, character) => {
        const longName = character.repeat(200);
        await client.$executeRawUnsafe(
          `INSERT INTO "Registration"
            (id, "eventId", email, "firstName", "lastName", organization)
           VALUES
            ('unicode-1', 'event-a', 'unicode-1@example.com', $1, NULL, 'A'),
            ('unicode-2', 'event-a', 'unicode-2@example.com', $1, NULL, 'A')`,
          longName,
        );

        const first = await queryCrmPeopleCandidates(
          {
            eventId: "event-a",
            organizationId: null,
            q: "",
            kind: "REGISTRATION",
            cursor: null,
            pageSize: 1,
            includeOrganizationProspects: true,
          },
          postgresLoader(),
        );
        expect(
          first.candidates.map((candidate) => candidate.sourceKey),
        ).toEqual(["registration:unicode-1"]);
        expect(first.nextCursor).not.toBeNull();
        expect(first.nextCursor?.length).toBeLessThanOrEqual(512);
        expect(decodeCrmPeopleCursor(first.nextCursor)).toEqual({
          v: first.candidates[0].sortName,
          id: "registration:unicode-1",
        });

        const second = await queryCrmPeopleCandidates(
          {
            eventId: "event-a",
            organizationId: null,
            q: "",
            kind: "REGISTRATION",
            cursor: first.nextCursor,
            pageSize: 1,
            includeOrganizationProspects: true,
          },
          postgresLoader(),
        );
        expect(
          second.candidates.map((candidate) => candidate.sourceKey),
        ).toEqual(["registration:unicode-2"]);
      },
      30_000,
    );

    it("walks more than 2,000 persisted rows across all six sources", async () => {
      const perSource = 434;
      await execute(`INSERT INTO "CrmContact"
        (id, "organizationId", email, "firstName", "lastName")
        SELECT
          'contact-' || n,
          'org-a',
          'contact-' || n || '@example.com',
          'Person ' || LPAD(n::text, 4, '0'),
          'Shared'
        FROM generate_series(1, ${perSource}) n`);
      await execute(`INSERT INTO "CrmContactLink"
        ("contactId", "eventId", "subjectKind", "subjectId")
        SELECT
          'contact-' || n,
          'event-a',
          'PARTNER',
          'partner-' || n
        FROM generate_series(1, ${perSource}) n`);
      await execute(`INSERT INTO "Registration"
        (id, "eventId", email, "firstName", "lastName", organization)
        SELECT
          'registration-' || n,
          'event-a',
          'registration-' || n || '@example.com',
          'Person ' || LPAD(n::text, 4, '0'),
          'Shared',
          'Registration'
        FROM generate_series(1, ${perSource}) n`);
      await execute(`INSERT INTO "CfpSubmission"
        (id, "eventId", status, email, "firstName", "lastName", organization)
        SELECT
          'speaker-' || n,
          'event-a',
          'ACCEPTED',
          'speaker-' || n || '@example.com',
          'Person ' || LPAD(n::text, 4, '0'),
          'Shared',
          'Speaker'
        FROM generate_series(1, ${perSource}) n`);
      await execute(`INSERT INTO "Sponsor"
        (id, "contactEmail", "contactName", "companyName")
        SELECT
          'sponsor-' || n,
          'sponsor-' || n || '@example.com',
          'Person ' || LPAD(n::text, 4, '0') || ' Shared',
          'Sponsor'
        FROM generate_series(1, ${perSource}) n`);
      await execute(`INSERT INTO "EventSponsor" ("eventId", "sponsorId")
        SELECT 'event-a', 'sponsor-' || n
        FROM generate_series(1, ${perSource}) n`);
      await execute(`INSERT INTO "Vendor"
        (id, "eventId", "contactEmail", "contactName", name)
        SELECT
          'vendor-' || n,
          'event-a',
          'vendor-' || n || '@example.com',
          'Person ' || LPAD(n::text, 4, '0') || ' Shared',
          'Vendor'
        FROM generate_series(1, ${perSource}) n`);
      await execute(`INSERT INTO "VolunteerSignup" (id, "eventId", email, name)
        SELECT
          'volunteer-' || n,
          'event-a',
          'volunteer-' || n || '@example.com',
          'Person ' || LPAD(n::text, 4, '0') || ' Shared'
        FROM generate_series(1, ${perSource}) n`);

      const seen = new Set<string>();
      const bySource = new Map<string, number>();
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page = await queryCrmPeopleCandidates(
          {
            eventId: "event-a",
            organizationId: "org-a",
            q: "",
            kind: null,
            cursor,
            pageSize: 100,
            includeOrganizationProspects: true,
          },
          postgresLoader(),
        );
        for (const candidate of page.candidates) {
          expect(seen.has(candidate.sourceKey)).toBe(false);
          seen.add(candidate.sourceKey);
          bySource.set(
            candidate.source,
            (bySource.get(candidate.source) ?? 0) + 1,
          );
        }
        cursor = page.nextCursor;
        pages += 1;
        expect(pages).toBeLessThan(30);
      } while (cursor);

      expect(seen.size).toBe(perSource * 6);
      expect(Object.fromEntries(bySource)).toEqual({
        contact: perSource,
        registration: perSource,
        speaker: perSource,
        sponsor: perSource,
        vendor: perSource,
        volunteer: perSource,
      });
    }, 60_000);
  },
);
