/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAuthorized: vi.fn(),
  withSerializableRetry: vi.fn(),
  organizationFindUnique: vi.fn(),
  sectionFindMany: vi.fn(),
  sectionUpdateMany: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/authz', () => ({ requireAuthorized: mocks.requireAuthorized }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/prisma-retry', () => ({
  withSerializableRetry: mocks.withSerializableRetry,
}));

const { saveHomepageOrder } = await import(
  '@/app/(admin)/organizer/organization/homepage/actions'
);

const FIRST_AT = new Date('2026-09-06T12:00:00.000Z');
const SECOND_AT = new Date('2026-09-06T12:05:00.000Z');
const SAVED_AT = new Date('2026-09-06T13:00:00.000Z');

const currentRows = [
  { id: 'section_hero', key: 'hero', type: 'HERO', updatedAt: FIRST_AT },
  { id: 'section_news', key: 'news', type: 'NEWS', updatedAt: SECOND_AT },
];

const savedRows = [
  {
    id: 'section_news',
    key: 'news',
    type: 'NEWS',
    isVisible: false,
    orderIndex: 0,
    updatedAt: SAVED_AT,
  },
  {
    id: 'section_hero',
    key: 'hero',
    type: 'HERO',
    isVisible: true,
    orderIndex: 1,
    updatedAt: SAVED_AT,
  },
];

const reorderedInput = {
  organizationId: 'org_1',
  rows: [
    {
      id: 'section_news',
      key: 'news',
      type: 'NEWS',
      isVisible: false,
      updatedAt: SECOND_AT.toISOString(),
    },
    {
      id: 'section_hero',
      key: 'hero',
      type: 'HERO',
      isVisible: true,
      updatedAt: FIRST_AT.toISOString(),
    },
  ],
};

function txClient() {
  return {
    organization: { findUnique: mocks.organizationFindUnique },
    homepageSection: {
      findMany: mocks.sectionFindMany,
      updateMany: mocks.sectionUpdateMany,
    },
  };
}

describe('saveHomepageOrder authorization and atomic save (#1866)', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.requireAuthorized.mockResolvedValue('user_admin');
    mocks.organizationFindUnique.mockResolvedValue({ id: 'org_1' });
    mocks.sectionFindMany
      .mockResolvedValueOnce(currentRows)
      .mockResolvedValueOnce(savedRows);
    mocks.sectionUpdateMany.mockResolvedValue({ count: 1 });
    mocks.withSerializableRetry.mockImplementation(
      async (callback: (tx: ReturnType<typeof txClient>) => unknown) => callback(txClient()),
    );
  });

  it('authenticates before malformed input is parsed or any database work begins', async () => {
    mocks.requireAuthorized.mockRejectedValueOnce(new Error('NEXT_REDIRECT'));

    await expect(saveHomepageOrder(null)).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.requireAuthorized).toHaveBeenCalledWith(
      'organizer:admin',
      '/organizer/organization/homepage',
    );
    expect(mocks.withSerializableRetry).not.toHaveBeenCalled();
  });

  it('normalizes array position and scopes every guarded write to the Organization', async () => {
    const result = await saveHomepageOrder(reorderedInput);

    expect(result).toEqual({
      ok: true,
      rows: savedRows.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() })),
    });
    expect(mocks.sectionUpdateMany).toHaveBeenNthCalledWith(1, {
      where: {
        id: 'section_news',
        organizationId: 'org_1',
        key: 'news',
        type: 'NEWS',
        updatedAt: SECOND_AT,
      },
      data: { orderIndex: 0, isVisible: false },
    });
    expect(mocks.sectionUpdateMany).toHaveBeenNthCalledWith(2, {
      where: {
        id: 'section_hero',
        organizationId: 'org_1',
        key: 'hero',
        type: 'HERO',
        updatedAt: FIRST_AT,
      },
      data: { orderIndex: 1, isVisible: true },
    });
    expect(mocks.sectionUpdateMany.mock.calls.flat()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ data: expect.objectContaining({ config: expect.anything() }) })]),
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/');
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/organization/homepage',
    );
  });

  it('rejects a cross-Organization or unknown id as a stale full set before writes', async () => {
    const result = await saveHomepageOrder({
      ...reorderedInput,
      rows: [
        reorderedInput.rows[0],
        { ...reorderedInput.rows[1], id: 'section_from_another_org' },
      ],
    });

    expect(result).toMatchObject({ ok: false, code: 'stale' });
    expect(mocks.sectionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('rejects a stale updatedAt snapshot before writes', async () => {
    const result = await saveHomepageOrder({
      ...reorderedInput,
      rows: [
        { ...reorderedInput.rows[0], updatedAt: '2026-09-06T11:00:00.000Z' },
        reorderedInput.rows[1],
      ],
    });

    expect(result).toMatchObject({ ok: false, code: 'stale' });
    expect(mocks.sectionUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects an omitted row rather than saving a caller-selected subset', async () => {
    const result = await saveHomepageOrder({
      ...reorderedInput,
      rows: [reorderedInput.rows[0]],
    });

    expect(result).toMatchObject({ ok: false, code: 'stale' });
    expect(mocks.sectionUpdateMany).not.toHaveBeenCalled();
  });

  it('rolls back earlier writes when a row changes between the read and guarded update', async () => {
    const persisted = new Map([
      ['section_hero', { orderIndex: 0, isVisible: true }],
      ['section_news', { orderIndex: 1, isVisible: true }],
    ]);
    mocks.sectionUpdateMany.mockImplementation(async (query) => {
      if (query.where.id === 'section_hero') return { count: 0 };
      persisted.set(query.where.id, { ...query.data });
      return { count: 1 };
    });
    mocks.withSerializableRetry.mockImplementation(
      async (callback: (tx: ReturnType<typeof txClient>) => unknown) => {
        const before = new Map(persisted);
        try {
          return await callback(txClient());
        } catch (error) {
          persisted.clear();
          for (const [key, value] of before) persisted.set(key, value);
          throw error;
        }
      },
    );

    const result = await saveHomepageOrder(reorderedInput);

    expect(result).toMatchObject({ ok: false, code: 'stale' });
    expect(persisted).toEqual(
      new Map([
        ['section_hero', { orderIndex: 0, isVisible: true }],
        ['section_news', { orderIndex: 1, isVisible: true }],
      ]),
    );
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('rejects unknown types and config-bearing adversarial rows before the transaction', async () => {
    expect(
      await saveHomepageOrder({
        organizationId: 'org_1',
        rows: [{ ...reorderedInput.rows[0], type: 'SCRIPT' }],
      }),
    ).toMatchObject({ ok: false, code: 'invalid' });
    expect(
      await saveHomepageOrder({
        organizationId: 'org_1',
        rows: [{ ...reorderedInput.rows[0], config: { html: '<script />' } }],
      }),
    ).toMatchObject({ ok: false, code: 'invalid' });
    expect(mocks.withSerializableRetry).not.toHaveBeenCalled();
  });
});
