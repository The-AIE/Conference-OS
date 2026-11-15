/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DISPOSABLE_STAMP_HINT,
  disposableStampTarget,
} from '@/lib/disposable-database-stamp';
import * as disposableStamp from '@/lib/disposable-database-stamp';
import { parseHomepageSectionConfig } from '@/lib/homepage-config-schema';
import { loadInstallProductionNeonTarget } from '../../scripts/apply-production-migrations.mjs';
import {
  isProductionDatabaseHost,
  PRODUCTION_DATABASE_HOST_MARKER,
} from '../../scripts/database-env-guard.mjs';
import {
  MAX_HOMEPAGE_SECTION_KEY_LENGTH,
  MAX_HOMEPAGE_MANIFEST_BYTES,
  MIN_HOMEPAGE_SECTION_KEY_LENGTH,
  __testOnlyRunProductionApplyWithDependencies,
  run,
  runProductionApply,
  type HomepageSeedDatabase,
  type HomepageSeedReceipt,
  type HomepageSeedRunOptions,
} from '../../scripts/seed-homepage-sections';

const SAFE_DATABASE_URL =
  'postgresql://operator:super-secret@localhost:5432/conference_os_test';
const MANIFEST_PATH = 'config/homepage/test.json';

type StoredRow = {
  key: string;
  type: string;
  orderIndex: number;
  isVisible: boolean;
  config: unknown;
};

type CreateData = StoredRow & { organizationId: string };

function cloneRows(rows: readonly StoredRow[]): StoredRow[] {
  return rows.map((row) => ({
    ...row,
    config: JSON.parse(JSON.stringify(row.config)) as unknown,
  }));
}

function createHarness(options?: {
  organizations?: Array<{ id: string; name: string }>;
  events?: string[];
  rows?: StoredRow[];
  txOrganizations?: Array<{ id: string; name: string }>;
  txRows?: StoredRow[];
  failCreateAt?: number;
  queryError?: Error;
  disconnectError?: Error;
  serializationFailures?: number;
}) {
  const organizations = options?.organizations ?? [{ id: 'org-internal-1', name: 'Space Jam' }];
  const events = new Set(options?.events ?? ['past-event']);
  const committed = cloneRows(options?.rows ?? []);
  const calls = {
    organizationReads: 0,
    eventReads: [] as string[],
    sectionReads: 0,
    transactionCount: 0,
    transactionOptions: [] as unknown[],
    creates: [] as CreateData[],
    disconnects: 0,
  };
  let serializationFailures = options?.serializationFailures ?? 0;

  function readClient(
    sourceRows: StoredRow[],
    sourceOrganizations: Array<{ id: string; name: string }>,
    transaction: boolean,
  ) {
    return {
      organization: {
        async findMany() {
          calls.organizationReads += 1;
          if (options?.queryError && !transaction) throw options.queryError;
          return sourceOrganizations.map((organization) => ({ ...organization }));
        },
      },
      event: {
        async findUnique(args: { where: { slug: string } }) {
          calls.eventReads.push(args.where.slug);
          return events.has(args.where.slug) ? { id: `event-id:${args.where.slug}` } : null;
        },
      },
      homepageSection: {
        async findMany(args: {
          where: { organizationId: string; key: { in: string[] } };
        }) {
          calls.sectionReads += 1;
          const keys = new Set(args.where.key.in);
          return cloneRows(sourceRows.filter((row) => keys.has(row.key)));
        },
      },
    };
  }

  const outer = readClient(committed, organizations, false);
  const database = {
    ...outer,
    async $transaction<T>(
      callback: (tx: never) => Promise<T>,
      txOptions: unknown,
    ): Promise<T> {
      calls.transactionCount += 1;
      calls.transactionOptions.push(txOptions);
      if (serializationFailures > 0) {
        serializationFailures -= 1;
        throw Object.assign(new Error('serialization conflict'), { code: 'P2034' });
      }
      const working = cloneRows(options?.txRows ?? committed);
      const txOrganizations = options?.txOrganizations ?? organizations;
      const txRead = readClient(working, txOrganizations, true);
      let createCount = 0;
      const tx = {
        ...txRead,
        homepageSection: {
          ...txRead.homepageSection,
          async create(args: { data: CreateData }) {
            createCount += 1;
            if (options?.failCreateAt === createCount) {
              throw new Error('db-host.example.invalid password=leak row-body-secret');
            }
            const { organizationId: _organizationId, ...row } = args.data;
            working.push({
              ...row,
              config: JSON.parse(JSON.stringify(row.config)) as unknown,
            });
            calls.creates.push(args.data);
            return { id: `private-created-id-${createCount}` };
          },
        },
      };
      const result = await callback(tx as never);
      committed.splice(0, committed.length, ...cloneRows(working));
      return result;
    },
    async $disconnect() {
      calls.disconnects += 1;
      if (options?.disconnectError) throw options.disconnectError;
    },
  } as unknown as HomepageSeedDatabase;

  return { database, committed, calls };
}

function encodeManifest(sections: unknown[]): Uint8Array {
  return Buffer.from(JSON.stringify({ version: 1, sections }), 'utf8');
}

function section(
  key: string,
  type: string,
  isVisible: boolean,
  config: unknown,
): Record<string, unknown> {
  return { key, type, isVisible, config };
}

const HERO = section('hero', 'HERO', true, {
  slides: [{ imageUrl: '/hero.webp', alt: 'People learning' }],
  ignored: 'parser-must-drop-this',
});

const ATA_HOMEPAGE_SECTION_KEYS = [
  'hero',
  'audience',
  'collage',
  'testimonials',
  'speakers',
  'story',
  'place',
  'theme',
  'days',
  'tracks',
  'tickets',
  'sponsorship',
  'commitment',
  'watch',
  'join',
] as const;

async function execute(options?: {
  bytes?: Uint8Array;
  argv?: string[];
  env?: Record<string, string | undefined>;
  harness?: ReturnType<typeof createHarness>;
  createDatabase?: (url: string) => HomepageSeedDatabase;
  writeReceipt?: (json: string) => void | Promise<void>;
  writeFallbackReceipt?: (json: string) => void | Promise<void>;
  registry?: HomepageSeedRunOptions['registry'];
}) {
  const harness = options?.harness ?? createHarness();
  const output: string[] = [];
  const fallback: string[] = [];
  const bytes = options?.bytes ?? encodeManifest([HERO]);
  const code = await run({
    argv: options?.argv ?? ['space-jam', MANIFEST_PATH],
    env: options?.env ?? { DATABASE_URL: SAFE_DATABASE_URL },
    manifestBytes: bytes,
    createDatabase: options?.createDatabase ?? (() => harness.database),
    writeReceipt:
      options?.writeReceipt ??
      ((json) => {
        output.push(json);
      }),
    writeFallbackReceipt:
      options?.writeFallbackReceipt ??
      ((json) => {
        fallback.push(json);
      }),
    registry: options?.registry,
  });
  return {
    code,
    output,
    fallback,
    receipt: output[0] ? (JSON.parse(output[0]) as HomepageSeedReceipt) : undefined,
    harness,
    bytes,
  };
}

const RECEIPT_KEYS = [
  'applyRequested',
  'conflicts',
  'counts',
  'creates',
  'manifestSha256',
  'mode',
  'mutationPerformed',
  'noOps',
  'state',
  'target',
  'version',
];

describe('seed-homepage-sections operator (#1867)', () => {
  it('defaults to dry-run, writes nothing, and emits the exact stable receipt', async () => {
    const result = await execute();

    expect(result.code).toBe(0);
    expect(result.harness.calls.transactionCount).toBe(0);
    expect(result.harness.calls.creates).toEqual([]);
    expect(result.output).toHaveLength(1);
    expect(result.fallback).toEqual([]);
    expect(Object.keys(result.receipt!).sort()).toEqual(RECEIPT_KEYS);
    expect(result.receipt).toEqual({
      version: 1,
      manifestSha256: createHash('sha256').update(result.bytes).digest('hex'),
      target: 'nonproduction',
      mode: 'dry-run',
      applyRequested: false,
      mutationPerformed: false,
      state: 'planned',
      creates: ['hero'],
      noOps: [],
      conflicts: [],
      counts: { creates: 1, noOps: 0, conflicts: 0 },
    });
  });

  it('accepts the exact 15 intended keys and both receipt-safe length boundaries', async () => {
    const minimumKey = 'a'.repeat(MIN_HOMEPAGE_SECTION_KEY_LENGTH);
    const maximumKey = `a${'0'.repeat(MAX_HOMEPAGE_SECTION_KEY_LENGTH - 1)}`;
    const keys = [...ATA_HOMEPAGE_SECTION_KEYS, minimumKey, maximumKey];
    const result = await execute({
      bytes: encodeManifest(
        keys.map((key) => section(key, 'NEWS', false, {})),
      ),
    });

    expect(result.code).toBe(0);
    expect(result.receipt?.creates).toEqual(keys);
  });

  it.each([
    ['empty', ''],
    ['over 64 characters', `a${'0'.repeat(MAX_HOMEPAGE_SECTION_KEY_LENGTH)}`],
    ['uppercase', 'Hero'],
    ['leading hyphen', '-hero'],
    ['trailing hyphen', 'hero-'],
    ['empty slug segment', 'hero--secondary'],
    ['underscore', 'hero_secondary'],
    ['whitespace', 'hero secondary'],
    ['non-ASCII', 'héro'],
  ])('refuses a non-receipt-safe section key: %s', async (_name, key) => {
    const createDatabase = vi.fn();
    const result = await execute({
      bytes: encodeManifest([section(key, 'NEWS', false, {})]),
      createDatabase,
    });

    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('refused');
    expect(result.receipt?.creates).toEqual([]);
    expect(createDatabase).not.toHaveBeenCalled();
  });

  it.each([
    [
      'would-be create URL',
      'https://db-host.example.invalid/private?secret=query',
      [],
    ],
    [
      'would-be no-op hostname',
      'db-host.example.invalid',
      [
        {
          key: 'db-host.example.invalid',
          type: 'NEWS',
          orderIndex: 0,
          isVisible: false,
          config: {},
        },
      ],
    ],
    [
      'would-be conflict query/secret',
      'sk_live_private_token=secret&scope=query',
      [
        {
          key: 'sk_live_private_token=secret&scope=query',
          type: 'HERO',
          orderIndex: 0,
          isVisible: true,
          config: { slides: [] },
        },
      ],
    ],
  ])('never reflects an unsafe key from a %s path', async (_name, key, rows) => {
    const harness = createHarness({ rows });
    const createDatabase = vi.fn(() => harness.database);
    const result = await execute({
      bytes: encodeManifest([section(key, 'NEWS', false, {})]),
      createDatabase,
    });
    const serialized = result.output.join('\n');

    expect(result.code).toBe(1);
    expect(result.receipt).toMatchObject({
      state: 'refused',
      creates: [],
      noOps: [],
      conflicts: [],
    });
    expect(createDatabase).not.toHaveBeenCalled();
    expect(serialized).not.toContain(key);
    expect(serialized).not.toMatch(
      /https?:|db-host\.example\.invalid|sk_live|secret|scope=query/u,
    );
  });

  it('applies normalized parser output inside one serializable transaction', async () => {
    const result = await execute({ argv: ['space-jam', MANIFEST_PATH, '--apply'] });

    expect(result.code).toBe(0);
    expect(result.harness.calls.transactionCount).toBe(1);
    expect(result.harness.calls.transactionOptions).toEqual([
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ]);
    expect(result.harness.calls.organizationReads).toBe(2);
    expect(result.harness.calls.sectionReads).toBe(2);
    expect(result.harness.calls.creates).toEqual([
      {
        organizationId: 'org-internal-1',
        key: 'hero',
        type: 'HERO',
        orderIndex: 0,
        isVisible: true,
        config: {
          slides: [{ imageUrl: '/hero.webp', alt: 'People learning' }],
        },
      },
    ]);
    expect(result.receipt?.state).toBe('applied');
    expect(result.receipt?.mutationPerformed).toBe(true);
  });

  it('normalizes portable eventSlug and proves the event after singleton organization proof', async () => {
    const bytes = encodeManifest([
      section('archive', 'SESSION_LIBRARY', true, {
        eventSlug: ' PAST-Event ',
        limit: 12,
      }),
    ]);
    const result = await execute({ bytes });

    expect(result.code).toBe(0);
    expect(result.harness.calls.eventReads).toEqual(['past-event']);
    expect(result.harness.calls.organizationReads).toBe(1);
    expect(result.receipt?.creates).toEqual(['archive']);
  });

  it.each([
    ['unregistered', section('news', 'NEWS', false, {})],
    ['registered parser rejection', section('tickets', 'TICKETS', false, {})],
  ])('creates a hidden-empty %s row only as an inert placeholder', async (_name, row) => {
    const result = await execute({
      bytes: encodeManifest([row]),
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });

    expect(result.code).toBe(0);
    expect(result.harness.calls.creates[0]?.config).toEqual({});
    expect(result.harness.calls.creates[0]?.isVisible).toBe(false);
  });

  it('keeps registered hidden-empty MANIFESTO rows literal and idempotent before defaults', async () => {
    const row = section('story', 'MANIFESTO', false, {});
    expect(parseHomepageSectionConfig('MANIFESTO', {})).not.toEqual({});

    const create = await execute({
      bytes: encodeManifest([row]),
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });
    expect(create.code).toBe(0);
    expect(create.harness.calls.creates[0]?.config).toEqual({});

    const harness = createHarness({
      rows: [
        {
          key: 'story',
          type: 'MANIFESTO',
          orderIndex: 0,
          isVisible: false,
          config: {},
        },
      ],
    });
    const noOp = await execute({
      bytes: encodeManifest([row]),
      harness,
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });
    expect(noOp.code).toBe(0);
    expect(noOp.receipt?.noOps).toEqual(['story']);
    expect(harness.calls.creates).toEqual([]);
  });

  it('uses accepted registry parser output for a visible config', async () => {
    const result = await execute({
      bytes: encodeManifest([section('hero', 'HERO', true, {})]),
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });

    expect(result.code).toBe(0);
    expect(result.harness.calls.creates[0]?.config).toEqual({ slides: [] });
  });

  it('automatically uses a newly registered parser when that parser accepts', async () => {
    const parseConfig = vi.fn(() => Object.freeze(Object.assign(Object.create(null), { enabled: true })));
    const result = await execute({
      bytes: encodeManifest([section('news', 'NEWS', true, { enabled: 'yes' })]),
      registry: {
        getSchema: ((type: unknown) =>
          type === 'NEWS' ? { acceptedShape: '{}', parser: vi.fn() } : null) as never,
        parseConfig: parseConfig as never,
      },
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });

    expect(result.code).toBe(0);
    expect(parseConfig).toHaveBeenCalledWith('NEWS', { enabled: 'yes' });
    expect(result.harness.calls.creates[0]?.config).toEqual({ enabled: true });
  });

  it.each([
    ['visible unregistered', section('news', 'NEWS', true, {})],
    ['nonempty unregistered', section('news', 'NEWS', false, { body: 'invented' })],
    ['visible registered rejection', section('tickets', 'TICKETS', true, {})],
    ['nonempty registered rejection', section('tickets', 'TICKETS', false, { nope: true })],
  ])('refuses %s before constructing Prisma', async (_name, row) => {
    const createDatabase = vi.fn();
    const result = await execute({
      bytes: encodeManifest([row]),
      createDatabase,
    });

    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('refused');
    expect(createDatabase).not.toHaveBeenCalled();
  });

  it.each([
    ['malformed JSON', Buffer.from('{')],
    ['unexpected envelope field', Buffer.from('{"version":1,"sections":[],"id":"x"}')],
    [
      'unexpected row field',
      Buffer.from(
        '{"version":1,"sections":[{"key":"hero","type":"HERO","isVisible":true,"config":{},"orderIndex":9}]}',
      ),
    ],
    ['duplicate keys', encodeManifest([HERO, HERO])],
    ['unknown type', encodeManifest([section('x', 'NOT_A_SECTION', false, {})])],
    [
      'dangerous nested key',
      Buffer.from(
        '{"version":1,"sections":[{"key":"news","type":"NEWS","isVisible":false,"config":{"__proto__":{}}}]}',
      ),
    ],
    ['invalid UTF-8', Uint8Array.from([0xc3, 0x28])],
    ['manifest byte cap', new Uint8Array(MAX_HOMEPAGE_MANIFEST_BYTES + 1)],
    [
      'row cap',
      encodeManifest(
        Array.from({ length: 101 }, (_value, index) =>
          section(`news-${index}`, 'NEWS', false, {}),
        ),
      ),
    ],
    [
      'config depth cap',
      encodeManifest([
        section(
          'news',
          'NEWS',
          false,
          JSON.parse('{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{}}}}}}}}}}'),
        ),
      ]),
    ],
    [
      'config byte cap',
      encodeManifest([
        section('news', 'NEWS', false, { body: 'x'.repeat(32_769) }),
      ]),
    ],
  ])('rejects hostile manifest input: %s', async (_name, bytes) => {
    const createDatabase = vi.fn();
    const result = await execute({ bytes, createDatabase });
    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('refused');
    expect(createDatabase).not.toHaveBeenCalled();
  });

  it.each([
    ['zero organizations', []],
    [
      'multiple organizations',
      [
        { id: 'one', name: 'Space Jam' },
        { id: 'two', name: 'Other' },
      ],
    ],
    ['empty derived slug', [{ id: 'one', name: '!!!' }]],
  ])('refuses %s without entering a transaction', async (_name, organizations) => {
    const harness = createHarness({ organizations });
    const result = await execute({ harness });
    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('refused');
    expect(harness.calls.transactionCount).toBe(0);
  });

  it('refuses a wrong exact target slug and a missing normalized event target', async () => {
    const wrongSlug = await execute({ argv: ['other-org', MANIFEST_PATH] });
    expect(wrongSlug.code).toBe(1);
    expect(wrongSlug.harness.calls.transactionCount).toBe(0);

    const harness = createHarness({ events: [] });
    const missingEvent = await execute({
      harness,
      bytes: encodeManifest([
        section('archive', 'SESSION_LIBRARY', true, {
          eventSlug: 'PAST-EVENT',
          limit: 1,
        }),
      ]),
    });
    expect(missingEvent.code).toBe(1);
    expect(harness.calls.eventReads).toEqual(['past-event']);
    expect(harness.calls.transactionCount).toBe(0);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['malformed', 'not a database url'],
    [
      'protected',
      `postgresql://u:p@${PRODUCTION_DATABASE_HOST_MARKER}.pooler.us-east-1.aws.neon.tech/db`,
    ],
    [
      'driver redirect',
      `postgresql://u:p@localhost/db?host=${PRODUCTION_DATABASE_HOST_MARKER}.pooler.us-east-1.aws.neon.tech`,
    ],
  ])('refuses %s database target even when SEED_FORCE is set', async (_name, databaseUrl) => {
    const createDatabase = vi.fn();
    const result = await execute({
      env: { DATABASE_URL: databaseUrl, SEED_FORCE: '1', IMPORT_FORCE: '1' },
      createDatabase,
    });
    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('refused');
    expect(createDatabase).not.toHaveBeenCalled();
  });

  it('refuses an unproven host when SEED_FORCE is set and the stamp cannot authorize it', async () => {
    const createDatabase = vi.fn();
    const result = await execute({
      env: {
        DATABASE_URL: 'postgresql://u:p@unknown.example.invalid/db',
        SEED_FORCE: '1',
        IMPORT_FORCE: '1',
      },
      createDatabase,
    });
    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('refused');
    expect(createDatabase).toHaveBeenCalledTimes(1);
  });

  it('rejects bypass-like flags instead of treating them as authority', async () => {
    const createDatabase = vi.fn();
    const result = await execute({
      argv: ['space-jam', MANIFEST_PATH, '--i-know-this-is-production'],
      createDatabase,
    });
    expect(result.code).toBe(1);
    expect(createDatabase).not.toHaveBeenCalled();
  });

  it.each([
    ['type', { type: 'NEWS' }],
    ['orderIndex', { orderIndex: 8 }],
    ['isVisible', { isVisible: false }],
    ['config', { config: { slides: [] } }],
  ])('classifies %s drift and blocks every pending create', async (field, patch) => {
    const existing = {
      key: 'hero',
      type: 'HERO',
      orderIndex: 0,
      isVisible: true,
      config: { slides: [{ imageUrl: '/hero.webp', alt: 'People learning' }] },
      ...patch,
    };
    const harness = createHarness({ rows: [existing] });
    const result = await execute({
      harness,
      bytes: encodeManifest([HERO, section('news', 'NEWS', false, {})]),
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });
    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('conflict');
    expect(result.receipt?.conflicts[0]?.changedFields).toContain(field);
    expect(result.receipt?.creates).toEqual(['news']);
    expect(harness.calls.transactionCount).toBe(0);
    expect(harness.committed).toEqual([existing]);
  });

  it('treats only independently valid hidden-empty parser failures as no-ops', async () => {
    const validHarness = createHarness({
      rows: [{ key: 'tickets', type: 'TICKETS', orderIndex: 0, isVisible: false, config: {} }],
    });
    const valid = await execute({
      harness: validHarness,
      bytes: encodeManifest([section('tickets', 'TICKETS', false, {})]),
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });
    expect(valid.code).toBe(0);
    expect(valid.receipt?.noOps).toEqual(['tickets']);
    expect(validHarness.calls.creates).toEqual([]);

    const invalidHarness = createHarness({
      rows: [
        {
          key: 'tickets',
          type: 'TICKETS',
          orderIndex: 0,
          isVisible: false,
          config: { invented: true },
        },
      ],
    });
    const invalid = await execute({
      harness: invalidHarness,
      bytes: encodeManifest([section('tickets', 'TICKETS', false, {})]),
    });
    expect(invalid.code).toBe(1);
    expect(invalid.receipt?.state).toBe('conflict');
    expect(invalid.receipt?.conflicts[0]?.changedFields).toContain('config');
  });

  it('compares normalized JSON structurally and leaves keys absent from the manifest untouched', async () => {
    const existingRows = [
      {
        key: 'hero',
        type: 'HERO',
        orderIndex: 0,
        isVisible: true,
        config: { slides: [{ alt: 'People learning', imageUrl: '/hero.webp' }] },
      },
      { key: 'outside', type: 'NEWS', orderIndex: 9, isVisible: false, config: {} },
    ];
    const harness = createHarness({ rows: existingRows });
    const result = await execute({
      harness,
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });

    expect(result.code).toBe(0);
    expect(result.receipt?.noOps).toEqual(['hero']);
    expect(harness.calls.creates).toEqual([]);
    expect(harness.committed).toEqual(existingRows);
  });

  it('aborts when the in-transaction state reread changes the preflight plan', async () => {
    const harness = createHarness({
      txRows: [
        {
          key: 'hero',
          type: 'HERO',
          orderIndex: 0,
          isVisible: true,
          config: { slides: [] },
        },
      ],
    });
    const result = await execute({
      harness,
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });
    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('failed');
    expect(harness.calls.transactionCount).toBe(1);
    expect(harness.calls.creates).toEqual([]);
    expect(harness.committed).toEqual([]);
  });

  it('aborts when the singleton target changes inside the transaction', async () => {
    const harness = createHarness({
      txOrganizations: [{ id: 'different-private-id', name: 'Space Jam' }],
    });
    const result = await execute({
      harness,
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });
    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('failed');
    expect(harness.calls.transactionCount).toBe(1);
    expect(harness.calls.creates).toEqual([]);
  });

  it('retries the complete serializable callback only for P2034', async () => {
    const harness = createHarness({ serializationFailures: 1 });
    const result = await execute({
      harness,
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });
    expect(result.code).toBe(0);
    expect(harness.calls.transactionCount).toBe(2);
    expect(harness.calls.creates).toHaveLength(1);
    expect(harness.committed).toHaveLength(1);
  });

  it('throws through a mid-transaction error so all creates roll back', async () => {
    const harness = createHarness({ failCreateAt: 2 });
    const result = await execute({
      harness,
      bytes: encodeManifest([
        section('news', 'NEWS', false, {}),
        section('tickets', 'TICKETS', false, {}),
      ]),
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
    });
    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('failed');
    expect(result.receipt?.mutationPerformed).toBe(false);
    expect(harness.calls.transactionCount).toBe(1);
    expect(harness.committed).toEqual([]);
  });

  it('reports a successful mutation on the safe fallback channel when receipt output fails', async () => {
    const fallback: string[] = [];
    const result = await execute({
      argv: ['space-jam', MANIFEST_PATH, '--apply'],
      writeReceipt: () => {
        throw new Error('stdout unavailable');
      },
      writeFallbackReceipt: (json) => {
        fallback.push(json);
      },
    });
    expect(result.code).toBe(1);
    expect(result.output).toEqual([]);
    expect(fallback).toHaveLength(1);
    expect(JSON.parse(fallback[0]!)).toMatchObject({
      state: 'failed',
      mutationPerformed: true,
      creates: ['hero'],
    });
  });

  it('redacts supplied URL, credentials, database IDs, config bodies, and thrown details', async () => {
    const sensitiveUrl =
      'postgresql://operator:do-not-print@localhost:5432/private_database?secret=query';
    const harness = createHarness({
      queryError: new Error(
        `${sensitiveUrl} org-internal-1 private-config-body private-created-id`,
      ),
    });
    const result = await execute({
      harness,
      env: { DATABASE_URL: sensitiveUrl },
      bytes: encodeManifest([
        section('hero', 'HERO', true, {
          slides: [{ imageUrl: '/private-config-body.webp', alt: 'private-config-body' }],
        }),
      ]),
    });
    const serialized = result.output.join('\n');
    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('failed');
    expect(serialized).not.toContain(sensitiveUrl);
    expect(serialized).not.toContain('do-not-print');
    expect(serialized).not.toContain('org-internal-1');
    expect(serialized).not.toContain('private-config-body');
    expect(serialized).not.toContain('private-created-id');
    expect(serialized).not.toContain('localhost');
  });

  it('contains no update, delete, or skip-duplicates conflict escape hatch', () => {
    const source = readFileSync(
      path.resolve(__dirname, '../../scripts/seed-homepage-sections.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/homepageSection\.(?:update|updateMany|upsert|delete|deleteMany)\s*\(/u);
    expect(source).not.toMatch(/skipDuplicates\s*:\s*true/u);
    expect(source).toContain('tx.homepageSection.create({');
  });
});

/**
 * Generic homepage seeder disposable-stamp gate (#293).
 * Fakes only. The matching-stamp case must do the normal create, not stop
 * at the pre-stamp database-target refusal.
 */
const STAMP_DEV_URL =
  'postgresql://u:p@ep-quiet-river-a1b2c3d4-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require';
const STAMP_OTHER_DEV_URL =
  'postgresql://u:p@ep-calm-lake-e5f6a7b8-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require';
const STAMP_PROTECTED_URL =
  'postgresql://u:p@db.acme-events.example:5432/conferenceos?sslmode=require';
const STAMP_AMBIGUOUS_URL =
  'postgresql://u:p@ep-quiet-river-a1b2c3d4.us-east-2.aws.neon.tech/db?host=ep-calm-lake-e5f6a7b8.us-east-2.aws.neon.tech';
const STAMP_HOSTADDR_URL = `${STAMP_DEV_URL}&hostaddr=203.0.113.42`;
const STAMP_NULL_TARGET_URL =
  'postgresql://u:p@ep-quiet-river-a1b2c3d4-pooler.us-east-2.aws.neon.tech';
const STAMP_PROTECTED_LOOKALIKE = JSON.stringify([
  'db.acme-events.example',
  5432,
  'conferenceos',
  [],
]);
const STAMP_PROCEEDING =
  'Proceeding: this database is stamped disposable ' +
  '(check with `npm run db:stamp-disposable -- --status`).';

async function runStamped(input: {
  url?: string;
  apply?: boolean;
  stampTarget?: string | null;
  stampThrows?: boolean;
  seedForce?: string;
  bytes?: Uint8Array;
  argv?: string[];
  harness?: ReturnType<typeof createHarness>;
}) {
  const harness = input.harness ?? createHarness();
  const stamp = { reads: 0 };
  const database = Object.assign(harness.database, {
    disposableDatabaseStamp: {
      async findUnique() {
        stamp.reads += 1;
        if (input.stampThrows) throw new Error('stamp table missing');
        if (!input.stampTarget) return null;
        return {
          target: input.stampTarget,
          stampedBy: 'test',
          createdAt: new Date(0),
        };
      },
    },
  });
  const factory = vi.fn(() => database);
  const logs: string[] = [];
  const errors: string[] = [];
  const output: string[] = [];
  const env: Record<string, string | undefined> = {};
  if (input.url !== undefined) env.DATABASE_URL = input.url;
  if (input.seedForce !== undefined) env.SEED_FORCE = input.seedForce;
  const code = await run({
    argv: input.argv ?? ['space-jam', MANIFEST_PATH, ...(input.apply ? ['--apply'] : [])],
    env,
    manifestBytes: input.bytes ?? encodeManifest([HERO]),
    createDatabase: factory,
    log: (line: string) => {
      logs.push(line);
    },
    error: (line: string) => {
      errors.push(line);
    },
    writeReceipt: (json) => {
      output.push(json);
    },
    writeFallbackReceipt: () => {
      throw new Error('unexpected fallback receipt');
    },
  });
  return {
    code,
    logs: logs.join('\n'),
    errors: errors.join('\n'),
    receipt: output[0] ? (JSON.parse(output[0]) as HomepageSeedReceipt) : undefined,
    factory,
    stamp,
    calls: harness.calls,
    committed: harness.committed,
  };
}

describe('seed-homepage-sections disposable stamp (#293)', () => {
  beforeEach(() => {
    vi.stubEnv('PROTECTED_DATABASE_HOSTS', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('applies the normal create when the stamp target matches', async () => {
    expect(isProductionDatabaseHost(STAMP_DEV_URL)).toBe(true);
    const target = disposableStampTarget(STAMP_DEV_URL);
    expect(target).not.toBeNull();
    const result = await runStamped({
      url: STAMP_DEV_URL,
      apply: true,
      stampTarget: target,
    });

    expect(result.receipt?.state).not.toBe('refused');
    expect(result.code).toBe(0);
    expect(result.receipt?.state).toBe('applied');
    expect(result.receipt?.mutationPerformed).toBe(true);
    expect(result.logs).toContain(STAMP_PROCEEDING);
    expect(result.calls.creates).toEqual([
      {
        organizationId: 'org-internal-1',
        key: 'hero',
        type: 'HERO',
        orderIndex: 0,
        isVisible: true,
        config: {
          slides: [{ imageUrl: '/hero.webp', alt: 'People learning' }],
        },
      },
    ]);
    expect(result.calls.organizationReads).toBe(2);
    expect(result.calls.sectionReads).toBe(2);
    expect(result.calls.transactionCount).toBe(1);
    expect(result.stamp.reads).toBe(1);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.factory).toHaveBeenCalledWith(STAMP_DEV_URL);
    expect(result.calls.disconnects).toBe(1);
    expect(result.errors).not.toContain(DISPOSABLE_STAMP_HINT);
  });

  it('dry-runs the normal plan when the stamp target matches', async () => {
    const result = await runStamped({
      url: STAMP_DEV_URL,
      stampTarget: disposableStampTarget(STAMP_DEV_URL),
    });

    expect(result.code).toBe(0);
    expect(result.receipt?.state).toBe('planned');
    expect(result.receipt?.applyRequested).toBe(false);
    expect(result.receipt?.creates).toEqual(['hero']);
    expect(result.calls.creates).toEqual([]);
    expect(result.calls.transactionCount).toBe(0);
    expect(result.logs).toContain(STAMP_PROCEEDING);
    expect(result.stamp.reads).toBe(1);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it('refuses a protected host before the factory, even with a matching-looking stamp', async () => {
    vi.stubEnv('PROTECTED_DATABASE_HOSTS', 'db.acme-events.example');
    expect(isProductionDatabaseHost(STAMP_PROTECTED_URL)).toBe(true);
    expect(disposableStampTarget(STAMP_PROTECTED_URL)).toBeNull();

    const result = await runStamped({
      url: STAMP_PROTECTED_URL,
      apply: true,
      stampTarget: STAMP_PROTECTED_LOOKALIKE,
      seedForce: '1',
    });

    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('refused');
    expect(result.factory).not.toHaveBeenCalled();
    expect(result.stamp.reads).toBe(0);
    expect(result.calls.creates).toEqual([]);
    expect(result.calls.organizationReads).toBe(0);
    expect(result.calls.disconnects).toBe(0);
    expect(result.errors).toContain('database-target');
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.logs).not.toContain(STAMP_PROCEEDING);
  });

  it.each([
    ['malformed', 'not a database url'],
    ['whitespace', '   '],
    ['ambiguous', STAMP_AMBIGUOUS_URL],
    ['hostaddr', STAMP_HOSTADDR_URL],
    ['null-target', STAMP_NULL_TARGET_URL],
    ['missing', undefined],
  ])('refuses a %s target before the factory', async (_label, url) => {
    expect(disposableStampTarget(url)).toBeNull();
    const result = await runStamped({
      url,
      apply: true,
      stampTarget: STAMP_PROTECTED_LOOKALIKE,
    });
    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('refused');
    expect(result.factory).not.toHaveBeenCalled();
    expect(result.stamp.reads).toBe(0);
    expect(result.calls.creates).toEqual([]);
    expect(result.calls.disconnects).toBe(0);
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.logs).not.toContain(STAMP_PROCEEDING);
  });

  it.each([
    ['missing', null],
    ['mismatched', 'other'],
    ['unreadable', 'throws'],
  ])('refuses an eligible dev host when the stamp is %s', async (_label, mode) => {
    const copied = disposableStampTarget(STAMP_OTHER_DEV_URL);
    expect(disposableStampTarget(STAMP_DEV_URL)).not.toBeNull();
    expect(copied).not.toBe(disposableStampTarget(STAMP_DEV_URL));
    const result = await runStamped({
      url: STAMP_DEV_URL,
      apply: true,
      seedForce: '1',
      stampTarget: mode === 'other' ? copied : mode === 'throws' ? copied : null,
      stampThrows: mode === 'throws',
    });

    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('refused');
    expect(result.calls.creates).toEqual([]);
    expect(result.calls.organizationReads).toBe(0);
    expect(result.calls.transactionCount).toBe(0);
    expect(result.errors).toContain('database-target');
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.logs).not.toContain(STAMP_PROCEEDING);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.stamp.reads).toBe(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it('still refuses the wrong organization, a missing event, and a conflict after a matching stamp', async () => {
    const target = disposableStampTarget(STAMP_DEV_URL);
    const wrongOrg = await runStamped({
      url: STAMP_DEV_URL,
      apply: true,
      stampTarget: target,
      argv: ['other-org', MANIFEST_PATH, '--apply'],
    });
    expect(wrongOrg.code).toBe(1);
    expect(wrongOrg.receipt?.state).toBe('refused');
    expect(wrongOrg.calls.organizationReads).toBe(1);
    expect(wrongOrg.calls.creates).toEqual([]);
    expect(wrongOrg.calls.transactionCount).toBe(0);
    expect(wrongOrg.logs).toContain(STAMP_PROCEEDING);
    expect(wrongOrg.factory).toHaveBeenCalledTimes(1);
    expect(wrongOrg.calls.disconnects).toBe(1);

    const missingEvent = await runStamped({
      url: STAMP_DEV_URL,
      apply: true,
      stampTarget: target,
      bytes: encodeManifest([
        section('archive', 'SESSION_LIBRARY', true, {
          eventSlug: 'missing-event',
          limit: 1,
        }),
      ]),
    });
    expect(missingEvent.code).toBe(1);
    expect(missingEvent.receipt?.state).toBe('refused');
    expect(missingEvent.calls.eventReads).toEqual(['missing-event']);
    expect(missingEvent.calls.creates).toEqual([]);
    expect(missingEvent.calls.transactionCount).toBe(0);
    expect(missingEvent.calls.disconnects).toBe(1);

    const conflictHarness = createHarness({
      rows: [
        {
          key: 'hero',
          type: 'HERO',
          orderIndex: 0,
          isVisible: true,
          config: { slides: [] },
        },
      ],
    });
    const conflict = await runStamped({
      url: STAMP_DEV_URL,
      apply: true,
      stampTarget: target,
      harness: conflictHarness,
    });
    expect(conflict.code).toBe(1);
    expect(conflict.receipt?.state).toBe('conflict');
    expect(conflict.receipt?.conflicts[0]?.changedFields).toContain('config');
    expect(conflict.calls.creates).toEqual([]);
    expect(conflict.calls.transactionCount).toBe(0);
    expect(conflict.committed).toEqual([
      {
        key: 'hero',
        type: 'HERO',
        orderIndex: 0,
        isVisible: true,
        config: { slides: [] },
      },
    ]);
    expect(conflict.calls.disconnects).toBe(1);
  });

  it('disconnects when a stamped apply fails during the read or the write', async () => {
    const target = disposableStampTarget(STAMP_DEV_URL);
    const readFailure = await runStamped({
      url: STAMP_DEV_URL,
      apply: true,
      stampTarget: target,
      harness: createHarness({ queryError: new Error('read failed') }),
    });
    expect(readFailure.code).toBe(1);
    expect(readFailure.receipt?.state).toBe('failed');
    expect(readFailure.calls.creates).toEqual([]);
    expect(readFailure.stamp.reads).toBe(1);
    expect(readFailure.factory).toHaveBeenCalledTimes(1);
    expect(readFailure.calls.disconnects).toBe(1);

    const writeFailure = await runStamped({
      url: STAMP_DEV_URL,
      apply: true,
      stampTarget: target,
      bytes: encodeManifest([
        section('news', 'NEWS', false, {}),
        section('place', 'NEWS', false, {}),
      ]),
      harness: createHarness({ failCreateAt: 1 }),
    });
    expect(writeFailure.code).toBe(1);
    expect(writeFailure.receipt?.state).toBe('failed');
    expect(writeFailure.receipt?.mutationPerformed).toBe(false);
    expect(writeFailure.committed).toEqual([]);
    expect(writeFailure.calls.disconnects).toBe(1);
  });

  it('does not consult the stamp when the strict guard already allows the host', async () => {
    expect(isProductionDatabaseHost(SAFE_DATABASE_URL)).toBe(false);
    const result = await runStamped({
      url: SAFE_DATABASE_URL,
      apply: true,
      stampTarget: 'not-the-local-target',
    });
    expect(result.code).toBe(0);
    expect(result.receipt?.state).toBe('applied');
    expect(result.stamp.reads).toBe(0);
    expect(result.calls.creates).toHaveLength(1);
    expect(result.logs).not.toContain(STAMP_PROCEEDING);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it('rejects a hostile manifest before constructing a client on an eligible dev URL', async () => {
    const result = await runStamped({
      url: STAMP_DEV_URL,
      apply: true,
      stampTarget: disposableStampTarget(STAMP_DEV_URL),
      bytes: Buffer.from('{'),
    });
    expect(result.code).toBe(1);
    expect(result.receipt?.state).toBe('refused');
    expect(result.factory).not.toHaveBeenCalled();
    expect(result.stamp.reads).toBe(0);
    expect(result.calls.disconnects).toBe(0);
  });

  it('keeps production apply off the stamp, including a fake apply that writes', async () => {
    const source = readFileSync(
      path.resolve(__dirname, '../../scripts/seed-homepage-sections.ts'),
      'utf8',
    );
    const start = source.indexOf('export async function runProductionApply(');
    const end = source.indexOf('if (isMainModule(import.meta.url))');
    const productionSource = source.slice(start, end);
    expect(productionSource).toContain('async function runProductionApplyWithDependencies(');
    expect(productionSource).not.toContain('overriddenByDisposableStamp');
    expect(productionSource).not.toContain('DISPOSABLE_STAMP');
    expect(productionSource).not.toContain('disposableDatabaseStamp');
    expect(productionSource).not.toContain('disposableStampTarget');

    const stampSpy = vi.spyOn(disposableStamp, 'overriddenByDisposableStamp');
    const bytes = encodeManifest([HERO]);
    const digest = createHash('sha256').update(bytes).digest('hex');
    const ata = loadInstallProductionNeonTarget('conference-os-ata') as {
      endpointFingerprint: string;
      databaseName: string;
    };
    const ataUrl = `postgresql://u:p@${ata.endpointFingerprint}.us-east-1.aws.neon.tech/${ata.databaseName}?sslmode=require`;
    const harness = createHarness({
      organizations: [{ id: 'org-ata', name: 'All Things AI' }],
    });
    const stamp = { reads: 0 };
    const database = Object.assign(harness.database, {
      disposableDatabaseStamp: {
        async findUnique() {
          stamp.reads += 1;
          return {
            target: disposableStampTarget(STAMP_DEV_URL),
            stampedBy: 'test',
            createdAt: new Date(0),
          };
        },
      },
    });
    const createDatabase = vi.fn(() => database);
    const resolver = vi.fn(async () => ataUrl);
    const injectedErrors: string[] = [];
    const injected = await __testOnlyRunProductionApplyWithDependencies({
      argv: [`--manifest-sha256=${digest}`, '--apply'],
      env: {
        DATABASE_URL: STAMP_DEV_URL,
      },
      manifestBytes: bytes,
      createDatabase,
      resolveProductionDatabaseUrl: resolver,
      writeReceipt: () => undefined,
      writeFallbackReceipt: () => {
        throw new Error('unexpected fallback receipt');
      },
      writeError: (text) => {
        injectedErrors.push(text);
      },
    });

    expect(injected).toBe(0);
    expect(injectedErrors).toEqual([]);
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(createDatabase).toHaveBeenCalledTimes(1);
    expect(createDatabase).toHaveBeenCalledWith(ataUrl);
    expect(createDatabase).not.toHaveBeenCalledWith(STAMP_DEV_URL);
    expect(harness.calls.creates).toHaveLength(1);
    expect(harness.calls.creates[0]?.organizationId).toBe('org-ata');
    expect(stamp.reads).toBe(0);
    expect(harness.calls.disconnects).toBe(1);
    expect(stampSpy).not.toHaveBeenCalled();

    const realManifest = readFileSync(
      path.resolve(process.cwd(), 'config/homepage/all-things-ai.json'),
    );
    const realDigest = createHash('sha256').update(realManifest).digest('hex');
    const publicErrors: string[] = [];
    const publicOutput: string[] = [];
    const publicCode = await runProductionApply({
      argv: [`--manifest-sha256=${realDigest}`],
      env: {},
      writeReceipt: (json) => {
        publicOutput.push(json);
      },
      writeFallbackReceipt: () => {
        throw new Error('unexpected fallback receipt');
      },
      writeError: (text) => {
        publicErrors.push(text);
      },
    });
    const publicReceipt = JSON.parse(publicOutput[0] ?? '{}') as HomepageSeedReceipt;
    expect(publicCode).toBe(1);
    expect(publicReceipt.state).toBe('refused');
    expect(publicReceipt.target).toBe('production');
    expect(publicErrors.join('\n')).toMatch(/NEON_API_KEY|DATABASE_URL/);
    expect(publicErrors.join('\n')).not.toContain('real Prisma');
    expect(stampSpy).not.toHaveBeenCalled();
    expect(stamp.reads).toBe(0);
  });
});
