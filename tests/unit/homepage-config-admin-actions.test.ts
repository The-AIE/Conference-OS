/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_HOMEPAGE_CONFIG_BYTES,
  MAX_HOMEPAGE_CONFIG_DEPTH,
  MAX_HOMEPAGE_CONFIG_NODES,
  parseHomepageSectionConfig,
} from '@/lib/homepage-config-schema';

const mocks = vi.hoisted(() => ({
  requireAuthorized: vi.fn(),
  withSerializableRetry: vi.fn(),
  organizationFindUnique: vi.fn(),
  sectionFindFirst: vi.fn(),
  sectionUpdateMany: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/authz', () => ({ requireAuthorized: mocks.requireAuthorized }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/prisma-retry', () => ({
  withSerializableRetry: mocks.withSerializableRetry,
}));

const { saveHomepageConfig } = await import(
  '@/app/(admin)/organizer/organization/homepage/actions'
);

const UPDATED_AT = new Date('2026-09-07T12:00:00.000Z');
const SAVED_AT = new Date('2026-09-07T12:05:00.000Z');

function section(type = 'HERO', updatedAt = UPDATED_AT) {
  return {
    id: 'section_hero',
    key: 'hero',
    type,
    isVisible: true,
    orderIndex: 2,
    updatedAt,
  };
}

function input(type = 'HERO', config: unknown = { slides: [] }) {
  return {
    organizationId: 'org_1',
    id: 'section_hero',
    key: 'hero',
    type,
    updatedAt: UPDATED_AT.toISOString(),
    configJson: JSON.stringify(config),
  };
}

function txClient() {
  return {
    organization: { findUnique: mocks.organizationFindUnique },
    homepageSection: {
      findFirst: mocks.sectionFindFirst,
      updateMany: mocks.sectionUpdateMany,
    },
  };
}

function arrangeStoredType(type: string) {
  mocks.sectionFindFirst
    .mockResolvedValueOnce(section(type))
    .mockResolvedValueOnce(section(type, SAVED_AT));
}

describe('saveHomepageConfig site-admin, normalization, and concurrency contract (#1861)', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.requireAuthorized.mockResolvedValue('user_admin');
    mocks.organizationFindUnique.mockResolvedValue({ id: 'org_1' });
    arrangeStoredType('HERO');
    mocks.sectionUpdateMany.mockResolvedValue({ count: 1 });
    mocks.withSerializableRetry.mockImplementation(
      async (callback: (tx: ReturnType<typeof txClient>) => unknown) => callback(txClient()),
    );
  });

  it('authenticates before reading hostile request data or starting database work', async () => {
    let propertyRead = false;
    const hostile = Object.defineProperty({}, 'organizationId', {
      enumerable: true,
      get() {
        propertyRead = true;
        throw new Error('request getter ran');
      },
    });
    mocks.requireAuthorized.mockRejectedValueOnce(new Error('NEXT_REDIRECT'));

    await expect(saveHomepageConfig(hostile)).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.requireAuthorized).toHaveBeenCalledWith(
      'organizer:admin',
      '/organizer/organization/homepage',
    );
    expect(propertyRead).toBe(false);
    expect(mocks.withSerializableRetry).not.toHaveBeenCalled();
  });

  it('keeps authorization before payload parsing and calls the exact registry boundary', () => {
    const source = readFileSync(
      join(
        process.cwd(),
        'src/app/(admin)/organizer/organization/homepage/actions.ts',
      ),
      'utf8',
    );
    const configAction = source.slice(source.indexOf('export async function saveHomepageConfig'));

    expect(configAction.indexOf('await requireAuthorized(')).toBeGreaterThanOrEqual(0);
    expect(configAction.indexOf('await requireAuthorized(')).toBeLessThan(
      configAction.indexOf('validateHomepageConfigSaveInput(input)'),
    );
    expect(configAction).toContain(
      'parseHomepageSectionConfig(current.type, parsed.config)',
    );
    expect(configAction).not.toContain('.parser(');
  });

  it('writes only the server-normalized config behind every identity and version guard', async () => {
    const result = await saveHomepageConfig(
      input('HERO', {
        slides: [{ imageUrl: '/hero.webp', alt: 'People learning' }],
        ignored: 'not persisted',
      }),
    );

    const expectedConfig = {
      slides: [{ imageUrl: '/hero.webp', alt: 'People learning' }],
    };
    expect(mocks.sectionUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'section_hero',
        organizationId: 'org_1',
        key: 'hero',
        type: 'HERO',
        updatedAt: UPDATED_AT,
      },
      data: { config: expectedConfig },
    });
    expect(result).toEqual({
      ok: true,
      row: {
        ...section('HERO', SAVED_AT),
        updatedAt: SAVED_AT.toISOString(),
        config: expectedConfig,
      },
    });
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    expect(mocks.revalidatePath.mock.calls).toEqual([
      ['/'],
      ['/organizer/organization/homepage'],
    ]);
  });

  it.each([
    [
      'HERO',
      { slides: [{ imageUrl: '/hero.webp', alt: 'A room' }], unknown: true },
      { slides: [{ imageUrl: '/hero.webp', alt: 'A room' }] },
    ],
    [
      'SESSION_LIBRARY',
      { eventSlug: ' PAST-Event ', limit: 12, eventId: 'internal' },
      { eventSlug: 'past-event', limit: 12 },
    ],
    [
      'TICKETS',
      { publishFloorPrice: true, publishOnSaleDate: false, unknown: 'drop' },
      { publishFloorPrice: true, publishOnSaleDate: false },
    ],
    ['SPEAKERS', {}, { style: 'grid' }],
  ])(
    'persists and returns the exact idempotent %s registry output',
    async (type, submitted, expected) => {
      mocks.sectionFindFirst.mockReset();
      arrangeStoredType(type);

      const result = await saveHomepageConfig(input(type, submitted));
      const persisted = mocks.sectionUpdateMany.mock.calls[0]![0].data.config;

      expect(persisted).toEqual(expected);
      expect(result).toMatchObject({ ok: true, row: { config: expected } });
      expect(JSON.parse(JSON.stringify(persisted))).toEqual(expected);
      expect(JSON.parse(JSON.stringify(parseHomepageSectionConfig(type, persisted)))).toEqual(
        expected,
      );
    },
  );

  it.each([
    ['NEWS', '{}'],
    ['PHOTO_COLLAGE', '{}'],
    ['HERO', '{"slides":[],"nested":{"__proto__":{"polluted":true}}}'],
    ['HERO', '{not json'],
    ['HERO', `${' '.repeat(MAX_HOMEPAGE_CONFIG_BYTES)}{}`],
    [
      'HERO',
      JSON.stringify({ padding: 'é'.repeat(Math.floor(MAX_HOMEPAGE_CONFIG_BYTES / 2)) }),
    ],
    [
      'HERO',
      JSON.stringify(
        Array.from({ length: MAX_HOMEPAGE_CONFIG_DEPTH + 2 }).reduce<object>(
          (value) => ({ child: value }),
          {},
        ),
      ),
    ],
    [
      'HERO',
      JSON.stringify({
        padding: Array.from({ length: MAX_HOMEPAGE_CONFIG_NODES }, () => null),
      }),
    ],
  ])('rejects invalid, unregistered, or over-limit %s config with zero writes', async (type, configJson) => {
    mocks.sectionFindFirst.mockReset();
    arrangeStoredType(type);

    const result = await saveHomepageConfig({ ...input(type), configJson });

    expect(result).toMatchObject({ ok: false, code: 'invalid' });
    expect(mocks.sectionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('rejects extra payload keys before a transaction', async () => {
    const result = await saveHomepageConfig({ ...input(), isVisible: false });

    expect(result).toMatchObject({ ok: false, code: 'invalid' });
    expect(mocks.withSerializableRetry).not.toHaveBeenCalled();
    expect(mocks.sectionUpdateMany).not.toHaveBeenCalled();
  });

  it('returns fixed not-found and stale errors without writes or revalidation', async () => {
    mocks.organizationFindUnique.mockResolvedValueOnce(null);
    expect(await saveHomepageConfig(input())).toMatchObject({
      ok: false,
      code: 'not_found',
      message: 'Organization not found.',
    });

    mocks.sectionFindFirst.mockReset();
    mocks.sectionFindFirst.mockResolvedValueOnce(null);
    expect(await saveHomepageConfig(input())).toMatchObject({ ok: false, code: 'stale' });

    expect(mocks.sectionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('turns a lost guarded update into stale and never revalidates', async () => {
    mocks.sectionUpdateMany.mockResolvedValueOnce({ count: 0 });

    const result = await saveHomepageConfig(input());

    expect(result).toMatchObject({ ok: false, code: 'stale' });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('uses the stored type and rejects submitted identity drift before validation or write', async () => {
    mocks.sectionFindFirst.mockReset();
    mocks.sectionFindFirst.mockResolvedValueOnce(section('NEWS'));

    const result = await saveHomepageConfig(input('HERO'));

    expect(result).toMatchObject({ ok: false, code: 'stale' });
    expect(mocks.sectionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
