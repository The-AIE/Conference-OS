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
const authMocks = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));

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

vi.mock('@/lib/auth', () => ({
  getCurrentUser: authMocks.getCurrentUser,
  isClerkConfigured: false,
}));

import {
  claimCfpSubmissionsForCurrentUser,
  listProfileCfpSubmissions,
} from '@/lib/cfp-submission-claim';
import { findIdsMatchingVerifiedEmails } from '@/lib/identity/verified-email-match';
import { summarizeProfileFoundRecords } from '@/lib/profile-found-records';
import { claimImportedRegistrationsForCurrentUser } from '@/lib/registration-claim';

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

const POSTGRES_BIN = postgresBinDir();
const IMPORTED_METADATA = { importedFrom: 'eventbrite' };

function actor(id: string, verifiedEmails: string[]) {
  return { id, email: verifiedEmails[0], verifiedEmails };
}

describe.runIf(Boolean(POSTGRES_BIN))(
  'verified-email matching, claims and profile reads against PostgreSQL (#2001)',
  () => {
    let directory = '';
    let dataDirectory = '';
    let serverStarted = false;
    let baseClient: PrismaClient;

    const execute = async (sql: string) => {
      await baseClient.$executeRawUnsafe(sql);
    };

    const insertRegistration = async (
      id: string,
      email: string,
      clerkUserId: string | null,
    ) => {
      await baseClient.$executeRaw`INSERT INTO "Registration" (id, email, "clerkUserId") VALUES (${id}, ${email}, ${clerkUserId})`;
    };

    const insertCfp = async (
      id: string,
      email: string,
      clerkUserId: string | null,
      talkTitle: string,
    ) => {
      await baseClient.$executeRaw`INSERT INTO "CfpSubmission" (id, "eventId", email, "clerkUserId", "talkTitle") VALUES (${id}, 'event_2026', ${email}, ${clerkUserId}, ${talkTitle})`;
    };

    const registrationOwner = async (id: string) =>
      (
        await baseClient.registration.findUnique({
          where: { id },
          select: { clerkUserId: true },
        })
      )?.clerkUserId;

    const cfpOwner = async (id: string) =>
      (
        await baseClient.cfpSubmission.findUnique({
          where: { id },
          select: { clerkUserId: true },
        })
      )?.clerkUserId;

    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), 'cos-verified-email-'));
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
      database.client = baseClient;

      // Only the columns these code paths read or write.
      for (const statement of [
        `CREATE TYPE "CfpStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'ACCEPTED', 'DECLINED', 'WAITLISTED', 'WITHDRAWN', 'CONFIRMED', 'NO_SHOW')`,
        `CREATE TABLE "Event" (
          id text PRIMARY KEY,
          name text NOT NULL,
          slug text NOT NULL
        )`,
        `CREATE TABLE "Session" (
          id text PRIMARY KEY,
          title text NOT NULL
        )`,
        `CREATE TABLE "Registration" (
          id text PRIMARY KEY,
          "clerkUserId" text,
          email text NOT NULL
        )`,
        `CREATE TABLE "CfpSubmission" (
          id text PRIMARY KEY,
          "eventId" text NOT NULL REFERENCES "Event"(id),
          "clerkUserId" text,
          email text NOT NULL,
          "talkTitle" text NOT NULL,
          status "CfpStatus" NOT NULL DEFAULT 'SUBMITTED',
          "sessionId" text UNIQUE REFERENCES "Session"(id),
          "createdAt" timestamp(3) NOT NULL DEFAULT now(),
          "updatedAt" timestamp(3) NOT NULL DEFAULT now()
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
      authMocks.getCurrentUser.mockReset();
      await execute(
        `TRUNCATE "CfpSubmission", "Registration", "Session", "Event" CASCADE`,
      );
      await execute(
        `INSERT INTO "Event" (id, name, slug) VALUES ('event_2026', 'All Things AI 2026', 'all-things-ai-2026')`,
      );
    });

    it('matches literally: _ and % are not wildcards; stored case and surrounding spaces are ignored', async () => {
      await insertRegistration('reg_dot', 'ada.smith@example.com', null);
      await insertRegistration('reg_spaces', ' Ada.Smith@Example.com ', null);
      await insertRegistration('reg_other', 'grace@example.com', null);
      await insertCfp('cfp_dot', 'ada.smith@example.com', null, 'Dot talk');
      await insertCfp('cfp_spaces', ' Ada.Smith@Example.com ', null, 'Spaces talk');

      for (const table of ['registration', 'cfpSubmission'] as const) {
        await expect(
          findIdsMatchingVerifiedEmails(table, ['ada_smith@example.com']),
        ).resolves.toEqual([]);
        await expect(
          findIdsMatchingVerifiedEmails(table, ['a%@example.com']),
        ).resolves.toEqual([]);
        await expect(
          findIdsMatchingVerifiedEmails(table, [
            '%@%',
            '_@_',
            'ada.smith@example.co_',
          ]),
        ).resolves.toEqual([]);
      }
      expect(
        (
          await findIdsMatchingVerifiedEmails('registration', [
            'ada.smith@example.com',
          ])
        ).sort(),
      ).toEqual(['reg_dot', 'reg_spaces']);
      expect(
        (
          await findIdsMatchingVerifiedEmails('cfpSubmission', [
            ' ADA.SMITH@example.com',
          ])
        ).sort(),
      ).toEqual(['cfp_dot', 'cfp_spaces']);
    });

    it('trims exactly what JavaScript trim does on the stored side: tabs, line breaks, NBSP and BOM, never an interior space', async () => {
      await insertRegistration('reg_tab_crlf', '\tJane@Example.com\r\n', null);
      await insertRegistration('reg_space_bom', ' jane@example.com\uFEFF', null);
      await insertRegistration('reg_nbsp_ideographic', '\u00A0JANE@example.com\u3000', null);
      await insertRegistration('reg_interior', 'jane @example.com', null);
      await insertCfp('cfp_tab_crlf', '\tJane@Example.com\r\n', null, 'Tab talk');
      await insertCfp('cfp_space_bom', ' jane@example.com\uFEFF', null, 'BOM talk');
      await insertCfp('cfp_interior', 'jane @example.com', null, 'Interior talk');

      expect(
        (await findIdsMatchingVerifiedEmails('registration', ['jane@example.com'])).sort(),
      ).toEqual(['reg_nbsp_ideographic', 'reg_space_bom', 'reg_tab_crlf']);
      expect(
        (await findIdsMatchingVerifiedEmails('cfpSubmission', ['jane@example.com'])).sort(),
      ).toEqual(['cfp_space_bom', 'cfp_tab_crlf']);

      authMocks.getCurrentUser.mockResolvedValue(actor('user_jane', ['jane@example.com']));
      await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
        claimed: 3,
      });
      expect(await registrationOwner('reg_tab_crlf')).toBe('user_jane');
      expect(await registrationOwner('reg_interior')).toBeNull();
    });

    it('public register duplicate path: a verified ada_smith@ claims its own null-owner registration, never one stored as ada.smith@', async () => {
      // The v1 API now stores clerkUserId null (#2001), so both rows are
      // claimable by email; only the literal match may take one.
      await insertRegistration('reg_v1_dot', 'ada.smith@example.com', null);
      await insertRegistration('reg_v1_underscore', 'ada_smith@example.com', null);
      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_underscore', ['ada_smith@example.com']),
      );

      await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
        claimed: 1,
      });
      expect(await registrationOwner('reg_v1_underscore')).toBe('user_underscore');
      expect(await registrationOwner('reg_v1_dot')).toBeNull();
    });

    it('the registration claim never claims through a wildcard and claims a stored address with spaces', async () => {
      await insertRegistration('reg_spaces', ' Ada.Smith@Example.com ', null);

      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_underscore', ['ada_smith@example.com']),
      );
      await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
        claimed: 0,
      });
      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_percent', ['a%@example.com']),
      );
      await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
        claimed: 0,
      });
      expect(await registrationOwner('reg_spaces')).toBeNull();

      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_ada', ['ada.smith@example.com']),
      );
      await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
        claimed: 1,
      });
      expect(await registrationOwner('reg_spaces')).toBe('user_ada');
    });

    it('the CFP link never links through a wildcard and links a stored address with spaces', async () => {
      await insertCfp('cfp_dot', 'ada.smith@example.com', null, 'Dot talk');
      await insertCfp('cfp_spaces', ' Ada.Smith@Example.com ', null, 'Spaces talk');

      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_underscore', ['ada_smith@example.com']),
      );
      await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
        linked: 0,
      });
      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_percent', ['a%@example.com']),
      );
      await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
        linked: 0,
      });
      expect(await cfpOwner('cfp_dot')).toBeNull();
      expect(await cfpOwner('cfp_spaces')).toBeNull();

      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_ada', ['ada.smith@example.com']),
      );
      await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
        linked: 2,
      });
      expect(await cfpOwner('cfp_spaces')).toBe('user_ada');
    });

    it('profile reads and found records never show a CFP submission another account owns, even when its email matches', async () => {
      await insertCfp('cfp_a_real', 'former@work.example', 'user_a', "Account A's talk");
      await insertCfp(
        'cfp_synthetic',
        'former@work.example',
        'anon_123',
        "Synthetic owner's talk",
      );
      await insertCfp('cfp_unowned', ' Former@Work.example', null, 'Unowned talk');
      await insertCfp('cfp_mine', 'b@personal.example', 'user_b', "B's own talk");
      const verifiedEmails = ['b@personal.example', 'former@work.example'];
      const titles = (
        submissions: Awaited<ReturnType<typeof listProfileCfpSubmissions>>,
      ) =>
        summarizeProfileFoundRecords({ registrations: [], cfpSubmissions: submissions })
          .talks.map((talk) => talk.title)
          .sort();

      // Link failed on this render: owned rows plus UNOWNED matching rows.
      const fallback = await listProfileCfpSubmissions({
        clerkUserId: 'user_b',
        verifiedEmails,
        linkSucceeded: false,
      });
      expect(fallback.map((submission) => submission.id).sort()).toEqual([
        'cfp_mine',
        'cfp_unowned',
      ]);
      expect(titles(fallback)).toEqual(["B's own talk", 'Unowned talk']);

      // Link succeeded: the unowned row is claimed; other owners stay hidden.
      authMocks.getCurrentUser.mockResolvedValue(actor('user_b', verifiedEmails));
      await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
        linked: 1,
      });
      const owned = await listProfileCfpSubmissions({
        clerkUserId: 'user_b',
        verifiedEmails,
        linkSucceeded: true,
      });
      expect(owned.map((submission) => submission.id).sort()).toEqual([
        'cfp_mine',
        'cfp_unowned',
      ]);
      expect(titles(owned)).toEqual(["B's own talk", 'Unowned talk']);
      expect(owned[0]?.event.name).toBe('All Things AI 2026');
      expect(await cfpOwner('cfp_a_real')).toBe('user_a');
      expect(await cfpOwner('cfp_synthetic')).toBe('anon_123');
      expect(await cfpOwner('cfp_unowned')).toBe('user_b');
    });

    it('the registration claim skips a row re-pointed to another real account during the Clerk lookup', async () => {
      await insertRegistration('reg_eph', 'ada@example.com', 'user_ephemeral');
      authMocks.getCurrentUser.mockResolvedValue(actor('user_ada', ['ada@example.com']));

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: {
            getUser: async (id) => {
              await execute(
                `UPDATE "Registration" SET "clerkUserId" = 'user_grace_real' WHERE id = 'reg_eph'`,
              );
              return { id, publicMetadata: IMPORTED_METADATA };
            },
          },
        }),
      ).resolves.toEqual({ claimed: 0 });
      expect(await registrationOwner('reg_eph')).toBe('user_grace_real');
    });

    it('the registration claim skips a row whose email stopped matching during the Clerk lookup', async () => {
      await insertRegistration('reg_eph', 'ada@example.com', 'user_ephemeral');
      authMocks.getCurrentUser.mockResolvedValue(actor('user_ada', ['ada@example.com']));

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: {
            getUser: async (id) => {
              await execute(
                `UPDATE "Registration" SET email = 'grace@example.com' WHERE id = 'reg_eph'`,
              );
              return { id, publicMetadata: IMPORTED_METADATA };
            },
          },
        }),
      ).resolves.toEqual({ claimed: 0 });
      expect(await registrationOwner('reg_eph')).toBe('user_ephemeral');
    });

    it('the registration claim takes an imported-owner row whose owner and email are unchanged', async () => {
      await insertRegistration('reg_eph', ' ADA@example.com', 'user_ephemeral');
      await insertRegistration('reg_real', 'ada@example.com', 'user_grace_real');
      authMocks.getCurrentUser.mockResolvedValue(actor('user_ada', ['ada@example.com']));

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: {
            getUser: async (id) => ({
              id,
              publicMetadata: id === 'user_ephemeral' ? IMPORTED_METADATA : {},
            }),
          },
        }),
      ).resolves.toEqual({ claimed: 1 });
      expect(await registrationOwner('reg_eph')).toBe('user_ada');
      expect(await registrationOwner('reg_real')).toBe('user_grace_real');
    });
  },
);
