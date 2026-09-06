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
  eventFindUnique: vi.fn(),
  homepageFindMany: vi.fn(),
  phaseFindMany: vi.fn(),
  phaseDeleteMany: vi.fn(),
  phaseUpdateMany: vi.fn(),
  phaseCreate: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/authz', () => ({ requireAuthorized: mocks.requireAuthorized }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/prisma-retry', () => ({
  withSerializableRetry: mocks.withSerializableRetry,
}));

const { saveCampaignPhases } = await import(
  '@/app/(admin)/organizer/organization/homepage/campaign/actions'
);

const FIRST_AT = new Date('2026-11-01T14:00:00.000Z');
const SECOND_AT = new Date('2026-12-01T14:00:00.000Z');
const FIRST_UPDATED = new Date('2026-09-06T12:00:00.000Z');
const SECOND_UPDATED = new Date('2026-09-06T12:05:00.000Z');
const SAVED_AT = new Date('2026-09-06T13:00:00.000Z');

const currentRows = [
  {
    id: 'phase_1',
    key: 'announced',
    label: 'Conference announced',
    startsAt: FIRST_AT,
    ctaText: 'View schedule',
    ctaHref: '/events/example/schedule',
    altText: null,
    altHref: null,
    showKeys: ['schedule'],
    hideKeys: [],
    updatedAt: FIRST_UPDATED,
  },
  {
    id: 'phase_2',
    key: 'tickets',
    label: 'Tickets available',
    startsAt: SECOND_AT,
    ctaText: 'Register',
    ctaHref: '/events/example/register',
    altText: 'Questions?',
    altHref: '#contact',
    showKeys: ['contact'],
    hideKeys: ['manifesto'],
    updatedAt: SECOND_UPDATED,
  },
];

const savedRows = [
  { ...currentRows[1], startsAt: FIRST_AT, updatedAt: SAVED_AT },
  {
    id: 'phase_3',
    key: 'doors',
    label: 'Doors open',
    startsAt: SECOND_AT,
    ctaText: 'View schedule',
    ctaHref: '/events/example/schedule',
    altText: null,
    altHref: null,
    showKeys: ['schedule'],
    hideKeys: [],
    updatedAt: SAVED_AT,
  },
];

const saveInput = {
  organizationId: 'org_1',
  eventId: 'event_1',
  snapshot: currentRows.map(({ id, updatedAt }) => ({ id, updatedAt: updatedAt.toISOString() })),
  rows: [
    {
      ...currentRows[1],
      startsAt: FIRST_AT.toISOString(),
      updatedAt: SECOND_UPDATED.toISOString(),
    },
    {
      id: null,
      key: 'doors',
      label: ' Doors open ',
      startsAt: SECOND_AT.toISOString(),
      ctaText: ' View schedule ',
      ctaHref: '/events/example/schedule',
      altText: null,
      altHref: null,
      showKeys: ['schedule'],
      hideKeys: [],
      updatedAt: null,
    },
  ],
};

function txClient() {
  return {
    organization: { findUnique: mocks.organizationFindUnique },
    event: { findUnique: mocks.eventFindUnique },
    homepageSection: { findMany: mocks.homepageFindMany },
    campaignPhase: {
      findMany: mocks.phaseFindMany,
      deleteMany: mocks.phaseDeleteMany,
      updateMany: mocks.phaseUpdateMany,
      create: mocks.phaseCreate,
    },
  };
}

describe('saveCampaignPhases authorization and transaction (#1860)', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.requireAuthorized.mockResolvedValue('site_admin');
    mocks.organizationFindUnique.mockResolvedValue({ featuredEventId: 'event_1' });
    mocks.eventFindUnique.mockResolvedValue({ id: 'event_1', slug: 'example' });
    mocks.homepageFindMany.mockResolvedValue([
      { key: 'schedule' },
      { key: 'contact' },
      { key: 'manifesto' },
    ]);
    mocks.phaseFindMany
      .mockResolvedValueOnce(currentRows)
      .mockResolvedValueOnce(savedRows);
    mocks.phaseDeleteMany.mockResolvedValue({ count: 1 });
    mocks.phaseUpdateMany.mockResolvedValue({ count: 1 });
    mocks.phaseCreate.mockResolvedValue({ id: 'phase_3' });
    mocks.withSerializableRetry.mockImplementation(
      async (callback: (tx: ReturnType<typeof txClient>) => unknown) => callback(txClient()),
    );
  });

  it('authenticates before malformed input or database work', async () => {
    mocks.requireAuthorized.mockRejectedValueOnce(new Error('NEXT_REDIRECT'));

    await expect(saveCampaignPhases(null)).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.requireAuthorized).toHaveBeenCalledWith(
      'organizer:admin',
      '/organizer/organization/homepage/campaign',
    );
    expect(mocks.withSerializableRetry).not.toHaveBeenCalled();
  });

  it('scopes to the Organization featured event and atomically deletes, updates, and creates', async () => {
    const result = await saveCampaignPhases(saveInput);

    expect(mocks.organizationFindUnique).toHaveBeenCalledWith({
      where: { id: 'org_1' },
      select: { featuredEventId: true },
    });
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { id: 'event_1' },
      select: { id: true, slug: true },
    });
    expect(mocks.phaseDeleteMany).toHaveBeenCalledWith({
      where: { id: 'phase_1', eventId: 'event_1', updatedAt: FIRST_UPDATED },
    });
    expect(mocks.phaseUpdateMany).toHaveBeenCalledWith({
      where: { id: 'phase_2', eventId: 'event_1', updatedAt: SECOND_UPDATED },
      data: {
        label: 'Tickets available',
        startsAt: FIRST_AT,
        ctaText: 'Register',
        ctaHref: '/events/example/register',
        altText: 'Questions?',
        altHref: '#contact',
        showKeys: ['contact'],
        hideKeys: ['manifesto'],
      },
    });
    expect(mocks.phaseCreate).toHaveBeenCalledWith({
      data: {
        eventId: 'event_1',
        key: 'doors',
        label: 'Doors open',
        startsAt: SECOND_AT,
        ctaText: 'View schedule',
        ctaHref: '/events/example/schedule',
        altText: null,
        altHref: null,
        showKeys: ['schedule'],
        hideKeys: [],
      },
    });
    expect(result).toEqual({
      ok: true,
      rows: savedRows.map((row) => ({
        ...row,
        startsAt: row.startsAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      })),
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/');
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/organization/homepage/campaign',
    );
  });

  it('rejects a changed featured event and exact snapshot drift before writes', async () => {
    mocks.organizationFindUnique.mockResolvedValueOnce({ featuredEventId: 'replacement_event' });
    expect(await saveCampaignPhases(saveInput)).toMatchObject({ ok: false, code: 'stale' });
    expect(mocks.phaseFindMany).not.toHaveBeenCalled();

    mocks.organizationFindUnique.mockResolvedValueOnce({ featuredEventId: 'event_1' });
    mocks.phaseFindMany.mockReset();
    mocks.phaseFindMany.mockResolvedValueOnce([
      { ...currentRows[0], updatedAt: new Date('2026-09-06T12:30:00.000Z') },
      currentRows[1],
    ]);
    expect(await saveCampaignPhases(saveInput)).toMatchObject({ ok: false, code: 'stale' });
    expect(mocks.phaseDeleteMany).not.toHaveBeenCalled();
    expect(mocks.phaseUpdateMany).not.toHaveBeenCalled();
    expect(mocks.phaseCreate).not.toHaveBeenCalled();
  });

  it('rejects unknown homepage keys and unsafe URLs on the server before writes', async () => {
    const unknownKey = {
      ...saveInput,
      rows: [{ ...saveInput.rows[0], showKeys: ['not-configured'] }],
    };
    expect(await saveCampaignPhases(unknownKey)).toMatchObject({ ok: false, code: 'invalid' });

    mocks.phaseFindMany.mockReset();
    mocks.phaseFindMany.mockResolvedValueOnce(currentRows);
    const unsafe = {
      ...saveInput,
      rows: [{ ...saveInput.rows[0], ctaHref: 'javascript:alert(1)' }],
    };
    expect(await saveCampaignPhases(unsafe)).toMatchObject({ ok: false, code: 'invalid' });
    expect(mocks.phaseDeleteMany).not.toHaveBeenCalled();
    expect(mocks.phaseUpdateMany).not.toHaveBeenCalled();
    expect(mocks.phaseCreate).not.toHaveBeenCalled();
  });

  it('rejects key mutation for an existing stable phase', async () => {
    const result = await saveCampaignPhases({
      ...saveInput,
      rows: [{ ...saveInput.rows[0], key: 'renamed' }],
    });
    expect(result).toMatchObject({ ok: false, code: 'invalid', message: expect.stringMatching(/key.*cannot/i) });
    expect(mocks.phaseUpdateMany).not.toHaveBeenCalled();
  });

  it('rolls back earlier writes when a guarded update becomes stale mid-transaction', async () => {
    const persisted = new Map([
      ['phase_1', { label: 'Conference announced' }],
      ['phase_2', { label: 'Tickets available' }],
    ]);
    mocks.phaseDeleteMany.mockImplementation(async ({ where }) => {
      persisted.delete(where.id);
      return { count: 1 };
    });
    mocks.phaseUpdateMany.mockResolvedValueOnce({ count: 0 });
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

    expect(await saveCampaignPhases(saveInput)).toMatchObject({ ok: false, code: 'stale' });
    expect(persisted).toEqual(
      new Map([
        ['phase_1', { label: 'Conference announced' }],
        ['phase_2', { label: 'Tickets available' }],
      ]),
    );
    expect(mocks.phaseCreate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
