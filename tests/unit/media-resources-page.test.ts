/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MEDIA_RESOURCES_ROBOTS } from '@/lib/media-resources';

const mocks = vi.hoisted(() => ({
  resolveAccess: vi.fn(),
  assembleKit: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/media-resources-server', () => ({
  resolveMediaResourcesAccess: mocks.resolveAccess,
  assembleEventPressKit: mocks.assembleKit,
}));

vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

const { default: MediaResourcesPage, metadata } = await import(
  '@/app/(public)/events/[eventSlug]/media/resources/[accessToken]/page'
);

const TOKEN = 'clxxxxxxxxxxxxxxxxxxxxxx';

const kit = {
  eventName: 'Test Conf',
  eventSlug: 'test-conf',
  datesLabel: 'Monday, October 12, 2026',
  timezone: 'America/New_York',
  venue: {
    name: 'Durham Convention Center',
    address: '1 Civic Plaza',
    city: 'Durham',
    state: 'NC',
    zip: '27701',
    country: 'US',
  },
  brand: {
    logoUrl: 'https://cdn.example/logo.png',
    bannerUrl: null,
    websiteUrl: 'https://example.com',
    xHandle: null,
    linkedinUrl: null,
    hashtag: '#TestConf',
  },
  description: 'Event overview.',
  boilerplate: 'Organizer boilerplate.',
  speakers: [
    {
      id: 'grace-hopper',
      name: 'Grace Hopper',
      title: 'Rear Admiral',
      company: 'Navy',
      bio: 'COBOL.',
      photoUrl: 'https://cdn.example/grace.jpg',
      talks: [{ sessionId: 'sess_pub', title: 'Keynote', sessionType: 'KEYNOTE' }],
    },
  ],
  files: [
    {
      id: 'file_1',
      url: 'https://cdn.example/fact-sheet.pdf',
      filename: 'fact-sheet.pdf',
      kind: 'fact_sheet',
    },
  ],
};

describe('media resources public page (#793)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('exports robots: { index: false, follow: false }', () => {
    expect(metadata.robots).toEqual(MEDIA_RESOURCES_ROBOTS);
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it('renders the press kit for a valid approved token', async () => {
    mocks.resolveAccess.mockResolvedValue({
      ok: true,
      registration: {
        id: 'media_1',
        eventId: 'evt_1',
        outlet: 'Analytical Engine Weekly',
      },
    });
    mocks.assembleKit.mockResolvedValue(kit);

    const result = await MediaResourcesPage({
      params: Promise.resolve({
        eventSlug: 'test-conf',
        accessToken: TOKEN,
      }),
    });
    const html = renderToStaticMarkup(result);
    expect(html).toContain('Test Conf media resources');
    expect(html).toContain('Analytical Engine Weekly');
    expect(html).toContain('Grace Hopper');
    expect(html).toContain('Organizer boilerplate.');
    expect(html).toContain('fact-sheet.pdf');
    expect(html).toContain('Durham Convention Center');
    expect(html).not.toContain('Unpublished Person');
    expect(mocks.notFound).not.toHaveBeenCalled();
  });

  it('404s a nonexistent token', async () => {
    mocks.resolveAccess.mockResolvedValue({ ok: false, reason: 'not_found' });
    await expect(
      MediaResourcesPage({
        params: Promise.resolve({
          eventSlug: 'test-conf',
          accessToken: TOKEN,
        }),
      })
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
    expect(mocks.assembleKit).not.toHaveBeenCalled();
  });

  it('404s a SUBMITTED token', async () => {
    mocks.resolveAccess.mockResolvedValue({
      ok: false,
      reason: 'not_approved',
    });
    await expect(
      MediaResourcesPage({
        params: Promise.resolve({
          eventSlug: 'test-conf',
          accessToken: TOKEN,
        }),
      })
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
  });

  it('404s a DENIED token', async () => {
    mocks.resolveAccess.mockResolvedValue({
      ok: false,
      reason: 'not_approved',
    });
    await expect(
      MediaResourcesPage({
        params: Promise.resolve({
          eventSlug: 'test-conf',
          accessToken: TOKEN,
        }),
      })
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
  });

  it('404s a revoked token', async () => {
    mocks.resolveAccess.mockResolvedValue({ ok: false, reason: 'revoked' });
    await expect(
      MediaResourcesPage({
        params: Promise.resolve({
          eventSlug: 'test-conf',
          accessToken: TOKEN,
        }),
      })
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
  });
});

