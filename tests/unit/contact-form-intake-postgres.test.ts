/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const database = vi.hoisted(() => ({ client: null as PrismaClient | null }));
const serviceMocks = vi.hoisted(() => ({
  ensureQueues: vi.fn(),
  getPriority: vi.fn(),
  resolveCrm: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: new Proxy({} as PrismaClient, {
    get(_target, property) {
      if (!database.client)
        throw new Error('PostgreSQL test client is not ready');
      const value = Reflect.get(database.client, property, database.client);
      return typeof value === 'function' ? value.bind(database.client) : value;
    },
  }),
}));

vi.mock('@/lib/support/queues', () => ({
  ensureDefaultSupportQueues: serviceMocks.ensureQueues,
  getNewCasePriorityForQueue: serviceMocks.getPriority,
}));

vi.mock('@/lib/support/crm-link', () => ({
  resolveCrmLinkForSender: serviceMocks.resolveCrm,
}));

import {
  contactFormMessageId,
  persistContactFormIntake,
  type ContactFormIntakeInput,
} from '@/lib/support/form-intake';

function postgresBinDir(): string | null {
  try {
    const directory = execFileSync('pg_config', ['--bindir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return existsSync(join(directory, 'initdb')) &&
      existsSync(join(directory, 'pg_ctl'))
      ? directory
      : null;
  } catch {
    return null;
  }
}

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  if (!port) throw new Error('Could not reserve a PostgreSQL test port');
  return port;
}

function input(
  submissionId: string,
  overrides: Partial<ContactFormIntakeInput> = {},
): ContactFormIntakeInput {
  return {
    eventId: 'event-featured',
    eventSlug: 'featured-event',
    orgName: 'Example Org',
    submissionId,
    category: 'Sponsor',
    visitorEmail: 'ada@example.com',
    visitorName: 'Ada',
    message: 'We would like to sponsor.',
    ...overrides,
  };
}

const POSTGRES_BIN = postgresBinDir();

describe.runIf(Boolean(POSTGRES_BIN))(
  'contact-form intake PostgreSQL contract (#1216)',
  () => {
    let directory = '';
    let dataDirectory = '';
    let serverStarted = false;
    let baseClient: PrismaClient;
    let createPhases: number[] = [];
    let createArrivals = 0;
    let releaseCreatePhase: (() => void) | null = null;
    let createPhase = Promise.resolve();

    const execute = async (sql: string) => {
      await baseClient.$executeRawUnsafe(sql);
    };

    function armCreatePhases(phases: number[]) {
      createPhases = [...phases];
      createArrivals = 0;
      createPhase = new Promise<void>((resolve) => {
        releaseCreatePhase = resolve;
      });
    }

    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), 'cos-contact-intake-'));
      dataDirectory = join(directory, 'data');
      const port = await availablePort();
      execFileSync(
        join(POSTGRES_BIN as string, 'initdb'),
        [
          '-D',
          dataDirectory,
          '--auth=trust',
          '--username=postgres',
          '--encoding=UTF8',
          '--no-locale',
        ],
        { stdio: 'ignore' },
      );
      const postgresLog = join(directory, 'postgres.log');
      try {
        execFileSync(
          join(POSTGRES_BIN as string, 'pg_ctl'),
          [
            '-D',
            dataDirectory,
            '-l',
            postgresLog,
            '-o',
            `-F -p ${port} -h 127.0.0.1 -k ${directory}`,
            '-w',
            'start',
          ],
          { stdio: 'ignore' },
        );
        serverStarted = true;
      } catch (error) {
        const log = await readFile(postgresLog, 'utf8').catch(
          () => 'PostgreSQL did not produce a startup log.',
        );
        throw new Error(`PostgreSQL test server failed to start:\n${log}`, {
          cause: error,
        });
      }

      baseClient = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres`,
        }),
      });
      database.client = baseClient.$extends({
        query: {
          supportCase: {
            async create({ args, query }) {
              const target = createPhases[0];
              if (target) {
                const phase = createPhase;
                createArrivals += 1;
                if (createArrivals === target) {
                  createPhases.shift();
                  createArrivals = 0;
                  releaseCreatePhase?.();
                  createPhase = new Promise<void>((resolve) => {
                    releaseCreatePhase = resolve;
                  });
                }
                await phase;
              }
              return query(args);
            },
          },
        },
      }) as unknown as PrismaClient;

      for (const statement of [
        `CREATE TYPE "SupportCaseStatus" AS ENUM ('OPEN', 'PENDING', 'RESOLVED', 'CLOSED')`,
        `CREATE TYPE "SupportCasePriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT')`,
        `CREATE TYPE "SupportCaseMessageDirection" AS ENUM ('INBOUND', 'OUTBOUND')`,
        `CREATE TABLE "SupportQueue" (
          id text PRIMARY KEY,
          "eventId" text NOT NULL,
          name text NOT NULL,
          slug text NOT NULL,
          "inboundAddress" text,
          "slaMinutes" integer,
          "isDefault" boolean NOT NULL DEFAULT false,
          "sortOrder" integer NOT NULL DEFAULT 0,
          "emailUpdatesEnabled" boolean NOT NULL DEFAULT true,
          "defaultPriority" "SupportCasePriority",
          "createdAt" timestamp(3) NOT NULL DEFAULT now(),
          "updatedAt" timestamp(3) NOT NULL DEFAULT now(),
          UNIQUE ("eventId", slug)
        )`,
        `CREATE TABLE "SupportCase" (
          id text PRIMARY KEY,
          "eventId" text NOT NULL,
          "queueId" text NOT NULL,
          number integer NOT NULL,
          status "SupportCaseStatus" NOT NULL DEFAULT 'OPEN',
          priority "SupportCasePriority" NOT NULL DEFAULT 'NORMAL',
          "assigneeClerkId" text,
          subject text NOT NULL,
          "fromEmail" text NOT NULL,
          "fromName" text,
          "subjectKind" text,
          "subjectKindKey" text,
          "subjectId" text,
          "firstResponseAt" timestamp(3),
          "resolvedAt" timestamp(3),
          tags text[] NOT NULL DEFAULT '{}',
          "snoozedUntil" timestamp(3),
          "csatToken" text UNIQUE,
          "csatSentAt" timestamp(3),
          "csatScore" integer,
          "csatComment" text,
          "csatRespondedAt" timestamp(3),
          "createdAt" timestamp(3) NOT NULL DEFAULT now(),
          "updatedAt" timestamp(3) NOT NULL DEFAULT now(),
          UNIQUE ("eventId", number)
        )`,
        `CREATE TABLE "SupportCaseMessage" (
          id text PRIMARY KEY,
          "caseId" text NOT NULL,
          direction "SupportCaseMessageDirection" NOT NULL,
          "messageId" text NOT NULL UNIQUE,
          "inReplyTo" text,
          "referencesHeader" text,
          "fromEmail" text NOT NULL,
          "toEmails" text[] NOT NULL DEFAULT '{}',
          subject text,
          "bodyText" text,
          "bodyHtmlSanitized" text,
          "attachmentsJson" jsonb,
          "resendEmailId" text,
          "createdAt" timestamp(3) NOT NULL DEFAULT now(),
          FOREIGN KEY ("caseId") REFERENCES "SupportCase"(id) ON DELETE CASCADE
        )`,
      ]) {
        await execute(statement);
      }
    }, 30_000);

    afterAll(async () => {
      database.client = null;
      await baseClient?.$disconnect();
      if (dataDirectory && serverStarted) {
        execFileSync(
          join(POSTGRES_BIN as string, 'pg_ctl'),
          ['-D', dataDirectory, '-m', 'fast', '-w', 'stop'],
          { stdio: 'ignore' },
        );
      }
      if (directory) await rm(directory, { recursive: true, force: true });
    }, 30_000);

    beforeEach(async () => {
      createPhases = [];
      createArrivals = 0;
      releaseCreatePhase = null;
      createPhase = Promise.resolve();
      await execute(
        `TRUNCATE "SupportCaseMessage", "SupportCase", "SupportQueue" CASCADE`,
      );
      await execute(`INSERT INTO "SupportQueue"
        (id, "eventId", name, slug, "defaultPriority") VALUES
        ('queue-sponsors', 'event-featured', 'Sponsors', 'sponsors', 'HIGH')`);
      serviceMocks.ensureQueues.mockReset();
      serviceMocks.getPriority.mockReset();
      serviceMocks.resolveCrm.mockReset();
      serviceMocks.ensureQueues.mockResolvedValue({ created: 0, queues: [] });
      serviceMocks.getPriority.mockResolvedValue('HIGH');
      serviceMocks.resolveCrm.mockResolvedValue(null);
    });

    it('atomically converges concurrent replay on one case and message', async () => {
      const submissionId = '550e8400-e29b-41d4-a716-446655440000';
      armCreatePhases([2]);

      const results = await Promise.all([
        persistContactFormIntake(input(submissionId)),
        persistContactFormIntake(input(submissionId)),
      ]);

      expect(results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ ok: true, created: true }),
          expect.objectContaining({ ok: true, created: false }),
        ]),
      );
      expect(
        new Set(results.map((result) => result.ok && result.caseId)),
      ).toEqual(new Set([expect.any(String)]));
      expect(
        await baseClient.supportCase.count({
          where: { eventId: 'event-featured' },
        }),
      ).toBe(1);
      expect(
        await baseClient.supportCaseMessage.count({
          where: { messageId: contactFormMessageId(submissionId) },
        }),
      ).toBe(1);
    }, 30_000);

    it('persists six distinct synchronized writers through number collisions', async () => {
      armCreatePhases([6, 5, 4, 3, 2]);
      const submissions = Array.from({ length: 6 }, (_, index) =>
        input(`550e8400-e29b-41d4-a716-4466554400${index + 10}`, {
          visitorEmail: `visitor-${index}@example.com`,
        }),
      );

      const results = await Promise.all(
        submissions.map((submission) => persistContactFormIntake(submission)),
      );

      expect(results).toHaveLength(6);
      expect(results.every((result) => result.ok && result.created)).toBe(true);
      expect(
        await baseClient.supportCase.findMany({
          where: { eventId: 'event-featured' },
          orderBy: { number: 'asc' },
          select: { number: true },
        }),
      ).toEqual([1, 2, 3, 4, 5, 6].map((number) => ({ number })));
      expect(await baseClient.supportCaseMessage.count()).toBe(6);
    }, 60_000);
  },
);
