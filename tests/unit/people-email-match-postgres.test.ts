/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ prisma: {} }));

import { emailMatchIdsQuery, findIdsByEmail } from '@/lib/people/email-match';
import { EMAIL_TRIM_CHARACTERS } from '@/lib/people/normalize';

describe('emailMatchIdsQuery (#2001)', () => {
  it('compares literally and binds the trim characters and the emails as parameters', () => {
    const query = emailMatchIdsQuery('Registration', 'evt-1', ['ada_smith@example.com']);
    expect(query.text).toBe(
      'SELECT "id" FROM "Registration" WHERE "eventId" = $1 AND lower(btrim("email", $2::text)) = ANY($3::text[])',
    );
    expect(query.values).toEqual(['evt-1', EMAIL_TRIM_CHARACTERS, ['ada_smith@example.com']]);
    expect(query.text).not.toMatch(/like/i);
    for (const character of '\t\r\n\u00A0\uFEFF') expect(query.text).not.toContain(character);
  });

  it('rejects any table outside the allowlist', () => {
    expect(() => emailMatchIdsQuery('User"; DROP TABLE x; --' as never, 'evt-1', ['a@b.co'])).toThrow(
      'Unsupported email match table',
    );
  });

  it('no email match in the #2001 files uses Prisma insensitive mode (wildcard ILIKE)', () => {
    for (const file of [
      'src/lib/registrations/existing.ts',
      'src/app/(public)/events/[eventSlug]/cfp/actions.ts',
    ]) {
      expect(readFileSync(join(process.cwd(), file), 'utf8'), file).not.toMatch(/insensitive/);
    }
  });
});

function postgresBinDir(): string | null {
  try {
    const directory = execFileSync('pg_config', ['--bindir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return existsSync(join(directory, 'initdb')) && existsSync(join(directory, 'pg_ctl'))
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

describe.runIf(Boolean(POSTGRES_BIN))('findIdsByEmail PostgreSQL contract (#2001)', () => {
  let directory = '';
  let dataDirectory = '';
  let serverStarted = false;
  let client: PrismaClient;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cos-email-match-'));
    dataDirectory = join(directory, 'data');
    const port = await availablePort();
    const bin = POSTGRES_BIN as string;
    execFileSync(
      join(bin, 'initdb'),
      ['-D', dataDirectory, '--auth=trust', '--username=postgres', '--encoding=UTF8', '--no-locale'],
      { stdio: 'ignore' },
    );
    execFileSync(
      join(bin, 'pg_ctl'),
      ['-D', dataDirectory, '-l', join(directory, 'postgres.log'), '-o', `-F -p ${port} -h 127.0.0.1 -k ${directory}`, '-w', 'start'],
      { stdio: 'ignore' },
    );
    serverStarted = true;
    client = new PrismaClient({
      adapter: new PrismaPg({ connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres` }),
    });
    for (const table of ['Registration', 'CfpSubmission']) {
      await client.$executeRawUnsafe(
        `CREATE TABLE "${table}" (id text PRIMARY KEY, "eventId" text NOT NULL, email text NOT NULL)`,
      );
    }
    await client.$executeRawUnsafe(`INSERT INTO "Registration" (id, "eventId", email) VALUES
      ('reg-dot', 'evt-1', 'ada.smith@example.com'),
      ('reg-padded', 'evt-1', ' Jane@Example.com '),
      ('reg-other-event', 'evt-2', 'jane@example.com')`);
    await client.$executeRawUnsafe(`INSERT INTO "CfpSubmission" (id, "eventId", email) VALUES
      ('cfp-1', 'evt-1', 'grace@example.com'),
      ('cfp-2', 'evt-1', 'GRACE@example.com '),
      ('cfp-3', 'evt-1', 'gr_ce@example.com')`);
  }, 30_000);

  afterAll(async () => {
    await client?.$disconnect();
    if (dataDirectory && serverStarted) {
      execFileSync(join(POSTGRES_BIN as string, 'pg_ctl'), ['-D', dataDirectory, '-m', 'fast', '-w', 'stop'], {
        stdio: 'ignore',
      });
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('treats _ as a literal: ada_smith@ does not match ada.smith@', async () => {
    await expect(findIdsByEmail('Registration', 'evt-1', ['ada_smith@example.com'], client)).resolves.toEqual([]);
    await expect(findIdsByEmail('Registration', 'evt-1', ['ada.smith@example.com'], client)).resolves.toEqual([
      'reg-dot',
    ]);
  });

  it('treats % as a literal: %@example.com matches nothing', async () => {
    await expect(findIdsByEmail('Registration', 'evt-1', ['%@example.com'], client)).resolves.toEqual([]);
    await expect(findIdsByEmail('CfpSubmission', 'evt-1', ['%'], client)).resolves.toEqual([]);
  });

  it('matches a stored " Jane@Example.com " from jane@example.com, scoped to the event', async () => {
    await expect(findIdsByEmail('Registration', 'evt-1', ['jane@example.com'], client)).resolves.toEqual([
      'reg-padded',
    ]);
  });

  it('trims what JavaScript trim trims on the stored side: tabs, CR/LF, NBSP and BOM, never an interior space', async () => {
    const stored: Array<[string, string]> = [
      ['reg-ws-tab-crlf', '\tJane@Example.com\r\n'],
      ['reg-ws-space-bom', ' jane@example.com\uFEFF'],
      ['reg-ws-nbsp-ideographic', '\u00A0JANE@example.com\u3000'],
      ['reg-ws-interior', 'jane @example.com'],
    ];
    for (const [id, email] of stored) {
      await client.$executeRaw`INSERT INTO "Registration" (id, "eventId", email) VALUES (${id}, 'evt-ws', ${email})`;
    }
    const ids = await findIdsByEmail('Registration', 'evt-ws', ['jane@example.com'], client);
    expect(ids.sort()).toEqual(['reg-ws-nbsp-ideographic', 'reg-ws-space-bom', 'reg-ws-tab-crlf']);
  });

  it('counts only the same person on CfpSubmission, inside a transaction client', async () => {
    const ids = await client.$transaction((tx) => findIdsByEmail('CfpSubmission', 'evt-1', [' Grace@Example.com'], tx));
    expect(ids.sort()).toEqual(['cfp-1', 'cfp-2']);
  });
});
