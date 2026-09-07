/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAuthorized: vi.fn(),
  organizationFindFirst: vi.fn(),
}));

vi.mock('@/lib/authz', () => ({ requireAuthorized: mocks.requireAuthorized }));
vi.mock('@/lib/db', () => ({
  prisma: { organization: { findFirst: mocks.organizationFindFirst } },
}));
vi.mock('@/app/(admin)/organizer/organization/homepage/actions', () => ({
  saveHomepageConfig: vi.fn(),
  saveHomepageOrder: vi.fn(),
}));

const { default: HomepageOrderPage } = await import(
  '@/app/(admin)/organizer/organization/homepage/page'
);

describe('HomepageOrderPage site-admin boundary and read contract (#1866)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuthorized.mockResolvedValue('user_admin');
    mocks.organizationFindFirst.mockResolvedValue({
      id: 'org_1',
      name: 'ConferenceOS',
      homepageSections: [
        {
          id: 'section_hero',
          key: 'hero',
          type: 'HERO',
          orderIndex: 0,
          isVisible: true,
          config: { headline: 'Hello' },
          updatedAt: new Date('2026-09-06T12:00:00.000Z'),
        },
      ],
    });
  });

  it('authorizes before reading and queries deterministic order with an overflow sentinel', async () => {
    const html = renderToStaticMarkup(await HomepageOrderPage());

    expect(mocks.requireAuthorized).toHaveBeenCalledWith(
      'organizer:admin',
      '/organizer/organization/homepage',
    );
    expect(mocks.requireAuthorized.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.organizationFindFirst.mock.invocationCallOrder[0]!,
    );
    expect(mocks.organizationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          homepageSections: expect.objectContaining({
            orderBy: [{ orderIndex: 'asc' }, { key: 'asc' }],
            take: 101,
          }),
        }),
      }),
    );
    expect(html).toContain('<main');
    expect(html).toContain('Homepage order and visibility');
    expect(html).toContain('Homepage sections in display order');
    expect(html).toContain('href="/organizer/organization/homepage/campaign"');
    expect(html).toContain('Manage campaign phases');
    expect(html).toContain('Configuration JSON for hero');
    expect(html).toContain('Normalized configuration');
    expect(html).toContain('&quot;slides&quot;: []');
  });

  it('does not query data when the site-admin gate redirects', async () => {
    mocks.requireAuthorized.mockRejectedValueOnce(new Error('NEXT_REDIRECT'));

    await expect(HomepageOrderPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.organizationFindFirst).not.toHaveBeenCalled();
  });

  it('fails closed instead of presenting a partial editor over the row cap', async () => {
    mocks.organizationFindFirst.mockResolvedValueOnce({
      id: 'org_1',
      name: 'ConferenceOS',
      homepageSections: Array.from({ length: 101 }, (_, index) => ({
        id: `section_${index}`,
        key: `section-${index}`,
        type: 'HERO',
        orderIndex: index,
        isVisible: true,
        config: null,
        updatedAt: new Date('2026-09-06T12:00:00.000Z'),
      })),
    });

    const html = renderToStaticMarkup(await HomepageOrderPage());
    expect(html).toMatch(/more than 100 homepage sections/i);
    expect(html).not.toContain('Save homepage order');
  });

  it('fails closed when stored data contains a type this build does not support', async () => {
    mocks.organizationFindFirst.mockResolvedValueOnce({
      id: 'org_1',
      name: 'ConferenceOS',
      homepageSections: [
        {
          id: 'unknown',
          key: 'future-section',
          type: 'FUTURE_SECTION',
          orderIndex: 0,
          isVisible: true,
          config: null,
          updatedAt: new Date('2026-09-06T12:00:00.000Z'),
        },
      ],
    });

    const html = renderToStaticMarkup(await HomepageOrderPage());
    expect(html).toMatch(/not supported by this version/i);
    expect(html).not.toContain('Save homepage order');
  });

  it('keeps registered invalid config editable as an unsaved empty object and unregistered config read-only', async () => {
    mocks.organizationFindFirst.mockResolvedValueOnce({
      id: 'org_1',
      name: 'ConferenceOS',
      homepageSections: [
        {
          id: 'section_hero',
          key: 'hero',
          type: 'HERO',
          orderIndex: 0,
          isVisible: true,
          config: null,
          updatedAt: new Date('2026-09-06T12:00:00.000Z'),
        },
        {
          id: 'section_news',
          key: 'news',
          type: 'NEWS',
          orderIndex: 1,
          isVisible: true,
          config: { limit: 3 },
          updatedAt: new Date('2026-09-06T12:05:00.000Z'),
        },
      ],
    });

    const html = renderToStaticMarkup(await HomepageOrderPage());

    expect(html).toContain('Configuration JSON for hero');
    expect(html).toContain('<textarea');
    expect(html).toContain('>{}</textarea>');
    expect(html).not.toContain('Configuration JSON for news');
    expect(html).toContain('View read-only configuration');
    expect(html).toContain('&quot;limit&quot;: 3');
  });
});
