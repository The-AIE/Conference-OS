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
vi.mock('@/app/(admin)/organizer/organization/homepage/campaign/actions', () => ({
  saveCampaignPhases: vi.fn(),
}));

const { default: CampaignPhasePage } = await import(
  '@/app/(admin)/organizer/organization/homepage/campaign/page'
);

const organization = {
  id: 'org_1',
  name: 'ConferenceOS',
  homepageSections: [{ key: 'schedule' }, { key: 'contact' }],
  featuredEvent: {
    id: 'event_1',
    name: 'Example Conference',
    slug: 'example',
    campaignPhases: [
      {
        id: 'phase_1',
        key: 'announced',
        label: 'Conference announced',
        startsAt: new Date('2026-11-01T14:00:00.000Z'),
        ctaText: 'View schedule',
        ctaHref: '/events/example/schedule',
        altText: null,
        altHref: null,
        showKeys: ['schedule'],
        hideKeys: [],
        updatedAt: new Date('2026-09-06T12:00:00.000Z'),
      },
    ],
  },
};

describe('CampaignPhasePage site-admin and featured-event boundary (#1860)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuthorized.mockResolvedValue('site_admin');
    mocks.organizationFindFirst.mockResolvedValue(organization);
  });

  it('authorizes before a single featured-event-only bounded read', async () => {
    const html = renderToStaticMarkup(await CampaignPhasePage());

    expect(mocks.requireAuthorized).toHaveBeenCalledWith(
      'organizer:admin',
      '/organizer/organization/homepage/campaign',
    );
    expect(mocks.requireAuthorized.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.organizationFindFirst.mock.invocationCallOrder[0]!,
    );
    expect(mocks.organizationFindFirst).toHaveBeenCalledWith({
      select: {
        id: true,
        name: true,
        homepageSections: {
          select: { key: true },
          orderBy: { key: 'asc' },
          take: 101,
        },
        featuredEvent: {
          select: expect.objectContaining({
            id: true,
            name: true,
            slug: true,
            campaignPhases: expect.objectContaining({
              orderBy: [{ startsAt: 'asc' }, { key: 'asc' }],
              take: 101,
            }),
          }),
        },
      },
    });
    expect(html).toContain('Campaign phases');
    expect(html).toContain('Campaign phases in activation order');
  });

  it('does not query when the site-admin gate redirects', async () => {
    mocks.requireAuthorized.mockRejectedValueOnce(new Error('NEXT_REDIRECT'));
    await expect(CampaignPhasePage()).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.organizationFindFirst).not.toHaveBeenCalled();
  });

  it('shows a safe setup state when no featured event exists without selecting another event', async () => {
    mocks.organizationFindFirst.mockResolvedValueOnce({ ...organization, featuredEvent: null });
    const html = renderToStaticMarkup(await CampaignPhasePage());
    expect(html).toMatch(/choose a featured event/i);
    expect(html).not.toContain('Save campaign phases');
    expect(mocks.organizationFindFirst).toHaveBeenCalledTimes(1);
  });

  it('fails closed on load errors and either overflow sentinel', async () => {
    mocks.organizationFindFirst.mockRejectedValueOnce(new Error('database unavailable'));
    expect(renderToStaticMarkup(await CampaignPhasePage())).toMatch(/could not be loaded/i);

    mocks.organizationFindFirst.mockResolvedValueOnce({
      ...organization,
      featuredEvent: {
        ...organization.featuredEvent,
        campaignPhases: Array.from({ length: 101 }, (_, index) => ({
          ...organization.featuredEvent.campaignPhases[0],
          id: `phase_${index}`,
          key: `phase-${index}`,
        })),
      },
    });
    const html = renderToStaticMarkup(await CampaignPhasePage());
    expect(html).toMatch(/more than 100/i);
    expect(html).not.toContain('Save campaign phases');
  });
});
