/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const prisma = vi.hoisted(() => ({ event: { findUnique: vi.fn() } }));
vi.mock('@/lib/db', () => ({ prisma }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...props }, children),
}));

import VenuePage from '@/app/(public)/events/[eventSlug]/venue/page';

const venue = {
  name: 'Example Hall',
  address: '1 Example St',
  city: 'Example City',
  state: 'EX',
  zip: '00000',
  country: 'US',
  mapUrl: 'https://maps.example/hall',
  website: 'https://venue.example',
  parkingInfo: 'Nearby parking decks.',
  accessibilityInfo: 'Fully wheelchair accessible.',
  floorPlanUrls: [],
};

async function renderVenue(slug: string) {
  prisma.event.findUnique.mockResolvedValue({
    name: slug === 'example-conf' ? 'Example Conf' : 'Other Conf',
    venue,
  });
  return renderToStaticMarkup(
    await VenuePage({ params: Promise.resolve({ eventSlug: slug }) }),
  );
}

describe('public venue page', () => {
  beforeEach(() => prisma.event.findUnique.mockReset());

  it.each(['example-conf', 'other-conf'])(
    'renders stored venue details for %s and no editorial gallery',
    async (slug) => {
      const html = await renderVenue(slug);

      expect(html).toContain('Example Hall');
      expect(html).toContain('1 Example St');
      expect(html).toContain('Example City');
      expect(html).toContain('Nearby parking decks.');
      expect(html).toContain('Fully wheelchair accessible.');
      expect(html).toContain('Floor maps will be published closer to the event.');
      expect(html).not.toContain('<img');
      expect(html).not.toContain('Room to grow');
    },
  );
});
