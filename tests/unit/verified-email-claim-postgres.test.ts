/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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

const database = vi.hoisted(() => ({
  client: null as PrismaClient | null,
  /** One-shot hook run inside a transaction just before it reads SessionSpeaker rows. */
  beforeSpeakerRowsRead: null as null | (() => Promise<void>),
}));
const authMocks = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
const clerkMocks = vi.hoisted(() => ({ getUserList: vi.fn() }));

vi.mock('@/lib/db', () => {
  const bound = (target: object, property: PropertyKey) => {
    const value = Reflect.get(target, property, target);
    return typeof value === 'function' ? value.bind(target) : value;
  };
  // Lets a test pause a link transaction between its reads and its writes.
  const pausingTx = (tx: object) =>
    new Proxy(tx, {
      get(target, property) {
        const value = bound(target, property);
        if (property !== 'sessionSpeaker') return value;
        return new Proxy(value as object, {
          get(delegate, method) {
            const fn = bound(delegate, method);
            if (method !== 'findMany') return fn;
            return async (...args: unknown[]) => {
              const hook = database.beforeSpeakerRowsRead;
              database.beforeSpeakerRowsRead = null;
              if (hook) await hook();
              return (fn as (...a: unknown[]) => unknown)(...args);
            };
          },
        });
      },
    });
  return {
    prisma: new Proxy({} as PrismaClient, {
      get(_target, property) {
        const client = database.client;
        if (!client) throw new Error('PostgreSQL test client is not ready');
        if (property === '$transaction' && database.beforeSpeakerRowsRead) {
          return (callback: (tx: object) => Promise<unknown>) =>
            client.$transaction((tx) => callback(pausingTx(tx)));
        }
        return bound(client, property);
      },
    }),
  };
});

vi.mock('@/lib/auth', () => ({
  getCurrentUser: authMocks.getCurrentUser,
  isClerkConfigured: false,
}));

import {
  claimCfpSubmissionsForCurrentUser,
  listProfileCfpSubmissions,
} from '@/lib/cfp-submission-claim';
import { selectUserIdsWithVerifiedEmail } from '@/lib/identity/clerk';
import { setIdentityProviderForTests } from '@/lib/identity/provider';
import type { IdentityProvider } from '@/lib/identity/types';
import { findIdsMatchingVerifiedEmails } from '@/lib/identity/verified-email-match';
import { summarizeProfileFoundRecords } from '@/lib/profile-found-records';
import { claimImportedRegistrationsForCurrentUser } from '@/lib/registration-claim';
import {
  findSpeakerAccountByEmail,
  linkSessionSpeakerByEmail,
  linkSpeakerRecordsForCurrentUser,
  unlinkSessionSpeaker,
  writeSessionWithSpeakerLinkGuard,
} from '@/lib/speaker-account-link';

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

/**
 * Organizer lookups go through the identity provider seam, never a Clerk SDK.
 * The stand-in reads the mocked Clerk user list, then applies the adapter's
 * real verification filter.
 */
const speakerLookupProvider: IdentityProvider = {
  name: 'verified-email-postgres',
  isConfigured: () => true,
  resolveActor: async () => ({ status: 'unauthenticated' }),
  getSubject: async () => null,
  getActor: async () => null,
  findUserIdsWithVerifiedEmail: async (email) =>
    selectUserIdsWithVerifiedEmail(
      (await clerkMocks.getUserList({ emailAddress: [email] })).data,
      email,
    ),
};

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

    const linkOwner = async (table: string, id: string, column = 'clerkUserId') =>
      (
        await baseClient.$queryRawUnsafe<Array<{ owner: string | null }>>(
          `SELECT "${column}" AS owner FROM "${table}" WHERE id = $1`,
          id,
        )
      )[0]?.owner;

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
          title text NOT NULL,
          "eventId" text REFERENCES "Event"(id),
          "speakerName" text,
          "speakerClerkUserId" text
        )`,
        `CREATE TABLE "SessionSpeaker" (
          id text PRIMARY KEY,
          "sessionId" text NOT NULL REFERENCES "Session"(id),
          name text NOT NULL,
          "clerkUserId" text
        )`,
        `CREATE TABLE "SpeakerApplicant" (
          id text PRIMARY KEY,
          "emailNorm" text NOT NULL UNIQUE,
          "clerkUserId" text
        )`,
        `CREATE TABLE "UserProfile" (
          id text PRIMARY KEY,
          "clerkUserId" text NOT NULL UNIQUE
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
          "firstName" text NOT NULL DEFAULT '',
          "lastName" text NOT NULL DEFAULT '',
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
      setIdentityProviderForTests(null);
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
      clerkMocks.getUserList.mockReset();
      setIdentityProviderForTests(speakerLookupProvider);
      database.beforeSpeakerRowsRead = null;
      await execute(
        `TRUNCATE "SessionSpeaker", "SpeakerApplicant", "UserProfile", "CfpSubmission", "Registration", "Session", "Event" CASCADE`,
      );
      await execute(
        `INSERT INTO "Event" (id, name, slug) VALUES ('event_2026', 'Example Conf 2026', 'example-conf-2026')`,
      );
    });

    it('matches literally: _ and % are not wildcards; stored case and surrounding spaces are ignored', async () => {
      await insertRegistration('reg_dot', 'casey.nguyen@example.com', null);
      await insertRegistration('reg_spaces', ' Casey.Nguyen@Example.com ', null);
      await insertRegistration('reg_other', 'jordan@example.com', null);
      await insertCfp('cfp_dot', 'casey.nguyen@example.com', null, 'Dot talk');
      await insertCfp('cfp_spaces', ' Casey.Nguyen@Example.com ', null, 'Spaces talk');

      for (const table of ['registration', 'cfpSubmission'] as const) {
        await expect(
          findIdsMatchingVerifiedEmails(table, ['casey_nguyen@example.com']),
        ).resolves.toEqual([]);
        await expect(
          findIdsMatchingVerifiedEmails(table, ['a%@example.com']),
        ).resolves.toEqual([]);
        await expect(
          findIdsMatchingVerifiedEmails(table, [
            '%@%',
            '_@_',
            'casey.nguyen@example.co_',
          ]),
        ).resolves.toEqual([]);
      }
      expect(
        (
          await findIdsMatchingVerifiedEmails('registration', [
            'casey.nguyen@example.com',
          ])
        ).sort(),
      ).toEqual(['reg_dot', 'reg_spaces']);
      expect(
        (
          await findIdsMatchingVerifiedEmails('cfpSubmission', [
            ' CASEY.NGUYEN@example.com',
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

    it('public register duplicate path: a verified casey_nguyen@ claims its own null-owner registration, never one stored as casey.nguyen@', async () => {
      // The v1 API now stores clerkUserId null (#2001), so both rows are
      // claimable by email; only the literal match may take one.
      await insertRegistration('reg_v1_dot', 'casey.nguyen@example.com', null);
      await insertRegistration('reg_v1_underscore', 'casey_nguyen@example.com', null);
      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_underscore', ['casey_nguyen@example.com']),
      );

      await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
        claimed: 1,
      });
      expect(await registrationOwner('reg_v1_underscore')).toBe('user_underscore');
      expect(await registrationOwner('reg_v1_dot')).toBeNull();
    });

    it('the registration claim never claims through a wildcard and claims a stored address with spaces', async () => {
      await insertRegistration('reg_spaces', ' Casey.Nguyen@Example.com ', null);

      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_underscore', ['casey_nguyen@example.com']),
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
        actor('user_ada', ['casey.nguyen@example.com']),
      );
      await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
        claimed: 1,
      });
      expect(await registrationOwner('reg_spaces')).toBe('user_ada');
    });

    it('the CFP link never links through a wildcard and links a stored address with spaces', async () => {
      await insertCfp('cfp_dot', 'casey.nguyen@example.com', null, 'Dot talk');
      await insertCfp('cfp_spaces', ' Casey.Nguyen@Example.com ', null, 'Spaces talk');

      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_underscore', ['casey_nguyen@example.com']),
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
        actor('user_ada', ['casey.nguyen@example.com']),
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
      expect(owned[0]?.event.name).toBe('Example Conf 2026');
      expect(await cfpOwner('cfp_a_real')).toBe('user_a');
      expect(await cfpOwner('cfp_synthetic')).toBe('anon_123');
      expect(await cfpOwner('cfp_unowned')).toBe('user_b');
    });

    it('the registration claim skips a row re-pointed to another real account during the Clerk lookup', async () => {
      await insertRegistration('reg_eph', 'casey@example.com', 'user_ephemeral');
      authMocks.getCurrentUser.mockResolvedValue(actor('user_ada', ['casey@example.com']));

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
      await insertRegistration('reg_eph', 'casey@example.com', 'user_ephemeral');
      authMocks.getCurrentUser.mockResolvedValue(actor('user_ada', ['casey@example.com']));

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: {
            getUser: async (id) => {
              await execute(
                `UPDATE "Registration" SET email = 'jordan@example.com' WHERE id = 'reg_eph'`,
              );
              return { id, publicMetadata: IMPORTED_METADATA };
            },
          },
        }),
      ).resolves.toEqual({ claimed: 0 });
      expect(await registrationOwner('reg_eph')).toBe('user_ephemeral');
    });

    it('the registration claim takes an imported-owner row whose owner and email are unchanged', async () => {
      await insertRegistration('reg_eph', ' CASEY@example.com', 'user_ephemeral');
      await insertRegistration('reg_real', 'casey@example.com', 'user_grace_real');
      authMocks.getCurrentUser.mockResolvedValue(actor('user_ada', ['casey@example.com']));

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

    it('speaker record links match literally and write only null links (#2001 PR 2)', async () => {
      await execute(
        `INSERT INTO "SpeakerApplicant" (id, "emailNorm", "clerkUserId") VALUES ('app_ada', 'casey.nguyen@example.com', NULL), ('app_grace', 'jordan@example.com', 'user_grace')`,
      );
      await execute(
        `INSERT INTO "Session" (id, title, "eventId", "speakerName", "speakerClerkUserId") VALUES ('sess_ada', 'Casey talk', 'event_2026', ' Casey  Nguyen', NULL), ('sess_changed', 'Changed talk', 'event_2026', 'Jordan Chen', NULL), ('sess_taken', 'Taken talk', 'event_2026', 'Casey Nguyen', 'user_grace')`,
      );
      await execute(
        `INSERT INTO "CfpSubmission" (id, "eventId", email, "clerkUserId", "talkTitle", status, "sessionId", "firstName", "lastName") VALUES ('cfp_ada', 'event_2026', 'casey.nguyen@example.com', 'user_ada', 'Casey talk', 'ACCEPTED', 'sess_ada', 'Casey', 'Nguyen'), ('cfp_changed', 'event_2026', 'casey.nguyen@example.com', 'user_ada', 'Changed talk', 'ACCEPTED', 'sess_changed', 'Casey', 'Nguyen'), ('cfp_taken', 'event_2026', 'casey.nguyen@example.com', 'user_ada', 'Taken talk', 'CONFIRMED', 'sess_taken', 'Casey', 'Nguyen')`,
      );
      await execute(
        `INSERT INTO "SessionSpeaker" (id, "sessionId", name, "clerkUserId") VALUES ('sp_ada', 'sess_ada', ' casey  nguyen', NULL), ('sp_grace', 'sess_ada', 'Jordan Chen', NULL), ('sp_changed', 'sess_changed', 'Jordan Chen', NULL), ('sp_taken', 'sess_taken', 'Casey Nguyen', 'user_grace')`,
      );
      const none = { applicants: 0, sessions: 0, sessionSpeakers: 0 };

      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_underscore', ['casey_nguyen@example.com']),
      );
      await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual(none);
      expect(await linkOwner('SpeakerApplicant', 'app_ada')).toBeNull();

      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_ada', [' Casey.Nguyen@Example.com', 'jordan@example.com']),
      );
      await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual({
        applicants: 1,
        sessions: 1,
        sessionSpeakers: 1,
      });
      expect(await linkOwner('SpeakerApplicant', 'app_ada')).toBe('user_ada');
      expect(await linkOwner('SpeakerApplicant', 'app_grace')).toBe('user_grace');
      expect(await linkOwner('Session', 'sess_ada', 'speakerClerkUserId')).toBe('user_ada');
      // An organizer changed this session's speaker to Grace: Ada never takes it.
      expect(await linkOwner('Session', 'sess_changed', 'speakerClerkUserId')).toBeNull();
      expect(await linkOwner('SessionSpeaker', 'sp_changed')).toBeNull();
      expect(await linkOwner('Session', 'sess_taken', 'speakerClerkUserId')).toBe('user_grace');
      expect(await linkOwner('SessionSpeaker', 'sp_ada')).toBe('user_ada');
      expect(await linkOwner('SessionSpeaker', 'sp_grace')).toBeNull();
      expect(await linkOwner('SessionSpeaker', 'sp_taken')).toBe('user_grace');
      await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual(none);
    });

    it('an applicant emailNorm stored as "\\tCasey@Example.com\\r\\n" matches casey@example.com: the shared JavaScript-trim set, not plain btrim (#2001 PR 2)', async () => {
      await baseClient.$executeRaw`INSERT INTO "SpeakerApplicant" (id, "emailNorm", "clerkUserId") VALUES (${'app_tab_crlf'}, ${'\tCasey@Example.com\r\n'}, NULL), (${'app_interior'}, ${'casey @example.com'}, NULL)`;

      await expect(
        findIdsMatchingVerifiedEmails('speakerApplicant', ['casey@example.com']),
      ).resolves.toEqual(['app_tab_crlf']);

      authMocks.getCurrentUser.mockResolvedValue(actor('user_ada', ['casey@example.com']));
      await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual({
        applicants: 1,
        sessions: 0,
        sessionSpeakers: 0,
      });
      expect(await linkOwner('SpeakerApplicant', 'app_tab_crlf')).toBe('user_ada');
      expect(await linkOwner('SpeakerApplicant', 'app_interior')).toBeNull();
    });

    it('the /profile speaker link needs the proposal email verified on the account, not just ownership (#2001 round 1b)', async () => {
      await execute(
        `INSERT INTO "Session" (id, title, "eventId", "speakerName", "speakerClerkUserId") VALUES ('sess_alice', 'Alice talk', 'event_2026', 'Alice Jones', NULL), ('sess_ada', 'Casey talk', 'event_2026', 'Casey Nguyen', NULL)`,
      );
      // The assistant, signed in as themselves, submitted Alice's accepted talk under Alice's email.
      await execute(
        `INSERT INTO "CfpSubmission" (id, "eventId", email, "clerkUserId", "talkTitle", status, "sessionId", "firstName", "lastName") VALUES ('cfp_alice', 'event_2026', 'alice.jones@example.com', 'user_assistant', 'Alice talk', 'ACCEPTED', 'sess_alice', 'Alice', 'Jones'), ('cfp_ada', 'event_2026', ' Casey.Nguyen@Example.com ', 'user_ada', 'Casey talk', 'CONFIRMED', 'sess_ada', 'Casey', 'Nguyen')`,
      );
      await execute(
        `INSERT INTO "SessionSpeaker" (id, "sessionId", name, "clerkUserId") VALUES ('sp_alice', 'sess_alice', 'Alice Jones', NULL), ('sp_ada', 'sess_ada', 'Casey Nguyen', NULL)`,
      );
      const none = { applicants: 0, sessions: 0, sessionSpeakers: 0 };

      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_assistant', ['assistant@example.com']),
      );
      await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual(none);
      expect(await linkOwner('Session', 'sess_alice', 'speakerClerkUserId')).toBeNull();
      expect(await linkOwner('SessionSpeaker', 'sp_alice')).toBeNull();

      // Ada's proposal email is her verified SECONDARY address: that links.
      authMocks.getCurrentUser.mockResolvedValue(
        actor('user_ada', ['casey@work.example', 'casey.nguyen@example.com']),
      );
      await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual({
        applicants: 0,
        sessions: 1,
        sessionSpeakers: 1,
      });
      expect(await linkOwner('Session', 'sess_ada', 'speakerClerkUserId')).toBe('user_ada');
      expect(await linkOwner('SessionSpeaker', 'sp_ada')).toBe('user_ada');
      expect(await linkOwner('Session', 'sess_alice', 'speakerClerkUserId')).toBeNull();
    });

    it('link and unlink serialize on the Session row lock, so parent and child stay consistent (#2001 round 1)', async () => {
      // Already linked (e.g. by /profile) before this speaker row existed.
      await execute(
        `INSERT INTO "Session" (id, title, "eventId", "speakerName", "speakerClerkUserId") VALUES ('sess_lock', 'Lock talk', 'event_2026', 'Casey Nguyen', 'user_ada')`,
      );
      await execute(
        `INSERT INTO "SessionSpeaker" (id, "sessionId", name, "clerkUserId") VALUES ('sp_lock', 'sess_lock', 'Casey Nguyen', NULL)`,
      );
      clerkMocks.getUserList.mockResolvedValue({
        data: [
          {
            id: 'user_ada',
            emailAddresses: [{ emailAddress: 'casey@example.com', verification: { status: 'verified' } }],
          },
        ],
      });
      const lockWaiters = async () =>
        (
          await baseClient.$queryRawUnsafe<Array<{ waiting: number }>>(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`,
          )
        )[0]!.waiting;

      let markPaused!: () => void;
      const linkPaused = new Promise<void>((resolve) => (markPaused = resolve));
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      database.beforeSpeakerRowsRead = async () => {
        markPaused();
        await released;
      };

      // Link A has locked and read the session, and not yet written the row.
      const link = linkSessionSpeakerByEmail('sess_lock', 'casey@example.com', 'Casey Nguyen');
      let unlinkSettled = false;
      let unlink: ReturnType<typeof unlinkSessionSpeaker> | null = null;
      try {
        await linkPaused;
        unlink = unlinkSessionSpeaker('sess_lock', {
          speakerName: 'Casey Nguyen',
          clerkUserId: 'user_ada',
        });
        void unlink.finally(() => {
          unlinkSettled = true;
        });

        // The unlink must block on the lock until link A commits.
        let waiting = 0;
        const deadline = Date.now() + 5_000;
        while (!unlinkSettled && waiting === 0 && Date.now() < deadline) {
          waiting = await lockWaiters();
          if (waiting === 0) await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(unlinkSettled).toBe(false);
        expect(waiting).toBeGreaterThan(0);
      } finally {
        database.beforeSpeakerRowsRead = null;
        release();
      }

      await expect(link).resolves.toMatchObject({ ok: true, linked: true });
      await expect(unlink).resolves.toMatchObject({ ok: true, linked: false });
      // Unlink ran after link A committed: both parent and child are clear.
      expect(await linkOwner('Session', 'sess_lock', 'speakerClerkUserId')).toBeNull();
      expect(await linkOwner('SessionSpeaker', 'sp_lock')).toBeNull();
    });

    it('organizer lookup trusts only a Clerk-verified email and never re-points a linked session (#2001 PR 2)', async () => {
      // A buyer who stored the speaker's address on a registration proves nothing.
      await execute(
        `INSERT INTO "UserProfile" (id, "clerkUserId") VALUES ('profile_buyer', 'user_buyer')`,
      );
      await insertRegistration('reg_buyer', 'casey.nguyen@example.com', 'user_buyer');
      await execute(
        `INSERT INTO "Session" (id, title, "eventId", "speakerName", "speakerClerkUserId") VALUES ('sess_open', 'Open', 'event_2026', 'Casey Nguyen', NULL), ('sess_taken', 'Taken', 'event_2026', 'Casey Nguyen', 'user_grace')`,
      );
      // Clerk's email filter is loose; the helper must still verify the exact address.
      clerkMocks.getUserList.mockResolvedValue({
        data: [
          {
            id: 'user_buyer',
            emailAddresses: [{ emailAddress: 'buyer@example.com', verification: { status: 'verified' } }],
          },
          {
            id: 'user_ada',
            emailAddresses: [
              { emailAddress: ' Casey.Nguyen@Example.com', verification: { status: 'verified' } },
            ],
          },
        ],
      });

      await expect(findSpeakerAccountByEmail('casey_nguyen@example.com')).resolves.toMatchObject({ ok: false });
      await expect(findSpeakerAccountByEmail('a%@example.com')).resolves.toMatchObject({ ok: false });
      await expect(findSpeakerAccountByEmail('CASEY.nguyen@example.com')).resolves.toEqual({
        ok: true,
        clerkUserId: 'user_ada',
      });

      await expect(
        linkSessionSpeakerByEmail('sess_taken', 'casey.nguyen@example.com', 'Casey Nguyen'),
      ).resolves.toMatchObject({ ok: false });
      expect(await linkOwner('Session', 'sess_taken', 'speakerClerkUserId')).toBe('user_grace');
      await expect(
        linkSessionSpeakerByEmail('sess_open', 'casey.nguyen@example.com', 'Casey Nguyen'),
      ).resolves.toMatchObject({ ok: true, linked: true, eventSlug: 'example-conf-2026' });
      expect(await linkOwner('Session', 'sess_open', 'speakerClerkUserId')).toBe('user_ada');
    });

    it("a speaker replaced between the Clerk lookup and the Session lock is never linked, and a stale Unlink keeps the new speaker's link (#2001 round 3)", async () => {
      await execute(
        `INSERT INTO "Session" (id, title, "eventId", "speakerName", "speakerClerkUserId") VALUES ('sess_stale', 'Stale talk', 'event_2026', 'Casey Nguyen', NULL)`,
      );
      await execute(
        `INSERT INTO "SessionSpeaker" (id, "sessionId", name, "clerkUserId") VALUES ('sp_stale_ada', 'sess_stale', 'Casey Nguyen', NULL), ('sp_stale_grace', 'sess_stale', 'Jordan Chen', NULL)`,
      );
      const verifiedUser = (id: string, emailAddress: string) => ({
        id,
        emailAddresses: [{ emailAddress, verification: { status: 'verified' } }],
      });
      clerkMocks.getUserList.mockImplementationOnce(async () => {
        // Another organizer's save replaces Ada with Grace while this Link waits on Clerk.
        await writeSessionWithSpeakerLinkGuard('sess_stale', 'Jordan Chen', (tx, clearLink) =>
          tx.session.updateMany({
            where: { id: 'sess_stale' },
            data: { speakerName: 'Jordan Chen', ...clearLink },
          }),
        );
        return { data: [verifiedUser('user_ada', 'casey@example.com')] };
      });

      await expect(
        linkSessionSpeakerByEmail('sess_stale', 'casey@example.com', 'Casey Nguyen'),
      ).resolves.toEqual({
        ok: false,
        error: "This session's speaker changed while you were linking. Reopen the session and try again.",
      });
      expect(clerkMocks.getUserList).toHaveBeenCalledTimes(1);
      expect(await linkOwner('Session', 'sess_stale', 'speakerName')).toBe('Jordan Chen');
      expect(await linkOwner('Session', 'sess_stale', 'speakerClerkUserId')).toBeNull();
      expect(await linkOwner('SessionSpeaker', 'sp_stale_ada')).toBeNull();
      expect(await linkOwner('SessionSpeaker', 'sp_stale_grace')).toBeNull();

      // Grace is then linked for real; an Unlink still carrying Ada's name leaves it.
      clerkMocks.getUserList.mockResolvedValue({
        data: [verifiedUser('user_grace', 'jordan@example.com')],
      });
      await expect(
        linkSessionSpeakerByEmail('sess_stale', 'jordan@example.com', 'Jordan Chen'),
      ).resolves.toMatchObject({ ok: true, linked: true });
      await expect(
        unlinkSessionSpeaker('sess_stale', { speakerName: 'Casey Nguyen', clerkUserId: 'user_grace' }),
      ).resolves.toEqual({
        ok: false,
        error:
          "This session's speaker or account link changed while you were unlinking. Reopen the session and try again.",
      });
      expect(await linkOwner('Session', 'sess_stale', 'speakerClerkUserId')).toBe('user_grace');
      expect(await linkOwner('SessionSpeaker', 'sp_stale_grace')).toBe('user_grace');
    });

    it('replacing a linked speaker clears the session and speaker-row links under the Session lock; a same-key edit keeps them (#2001 round 2)', async () => {
      await execute(
        `INSERT INTO "Session" (id, title, "eventId", "speakerName", "speakerClerkUserId") VALUES ('sess_replace', 'Replace talk', 'event_2026', 'Casey Nguyen', 'user_ada'), ('sess_format', 'Format talk', 'event_2026', 'Casey Nguyen', 'user_ada')`,
      );
      await execute(
        `INSERT INTO "SessionSpeaker" (id, "sessionId", name, "clerkUserId") VALUES ('sp_replace_ada', 'sess_replace', 'Casey Nguyen', 'user_ada'), ('sp_replace_grace', 'sess_replace', 'Jordan Chen', NULL), ('sp_format_ada', 'sess_format', 'Casey Nguyen', 'user_ada')`,
      );
      // The same write shape the organizer save and the MCP tools use.
      const saveSpeakerName = (sessionId: string, speakerName: string) =>
        writeSessionWithSpeakerLinkGuard(sessionId, speakerName, (tx, clearLink) =>
          tx.session.updateMany({
            where: { id: sessionId },
            data: { speakerName, ...clearLink },
          }),
        );
      const lockWaiters = async () =>
        (
          await baseClient.$queryRawUnsafe<Array<{ waiting: number }>>(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`,
          )
        )[0]!.waiting;

      // Another transaction holds the Session row lock, as a link or unlink would.
      let markHeld!: () => void;
      const held = new Promise<void>((resolve) => (markHeld = resolve));
      let releaseLock!: () => void;
      const holder = baseClient.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(`SELECT id FROM "Session" WHERE id = 'sess_replace' FOR UPDATE`);
        markHeld();
        await new Promise<void>((resolve) => (releaseLock = resolve));
      });
      await held;
      let replaceSettled = false;
      const replace = saveSpeakerName('sess_replace', 'Jordan Chen');
      void replace.finally(() => {
        replaceSettled = true;
      });
      try {
        let waiting = 0;
        const deadline = Date.now() + 3_000;
        while (!replaceSettled && waiting === 0 && Date.now() < deadline) {
          waiting = await lockWaiters();
          if (waiting === 0) await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(replaceSettled).toBe(false);
        expect(waiting).toBeGreaterThan(0);
      } finally {
        releaseLock();
      }
      await holder;
      await expect(replace).resolves.toEqual({ count: 1 });

      expect(await linkOwner('Session', 'sess_replace', 'speakerClerkUserId')).toBeNull();
      expect(await linkOwner('SessionSpeaker', 'sp_replace_ada')).toBeNull();
      expect(await linkOwner('SessionSpeaker', 'sp_replace_grace')).toBeNull();
      // Another session linked to the same account is untouched.
      expect(await linkOwner('Session', 'sess_format', 'speakerClerkUserId')).toBe('user_ada');
      expect(await linkOwner('SessionSpeaker', 'sp_format_ada')).toBe('user_ada');

      // Letter case and spacing only: the same person keeps the link.
      await expect(saveSpeakerName('sess_format', '  casey   NGUYEN ')).resolves.toEqual({ count: 1 });
      expect(await linkOwner('Session', 'sess_format', 'speakerName')).toBe('  casey   NGUYEN ');
      expect(await linkOwner('Session', 'sess_format', 'speakerClerkUserId')).toBe('user_ada');
      expect(await linkOwner('SessionSpeaker', 'sp_format_ada')).toBe('user_ada');

      // A failed write rolls the clear back with it.
      await expect(
        writeSessionWithSpeakerLinkGuard('sess_format', 'Jordan Chen', async (tx, clearLink) => {
          await tx.session.updateMany({
            where: { id: 'sess_format' },
            data: { speakerName: 'Jordan Chen', ...clearLink },
          });
          throw new Error('Session not found for this event.');
        }),
      ).rejects.toThrow('Session not found for this event.');
      expect(await linkOwner('Session', 'sess_format', 'speakerName')).toBe('  casey   NGUYEN ');
      expect(await linkOwner('Session', 'sess_format', 'speakerClerkUserId')).toBe('user_ada');
    });
  },
);
