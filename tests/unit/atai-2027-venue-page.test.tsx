/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
vi.mock('next/image', () => ({
  default: ({ priority, ...props }: Record<string, unknown>) => {
    void priority;
    return React.createElement('img', props);
  },
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children?: React.ReactNode; [key: string]: unknown }) =>
    React.createElement('a', { href, ...props }, children),
}));

import VenuePage from '@/app/(public)/events/[eventSlug]/venue/page';

const venue = {
  name: 'Raleigh Convention Center',
  address: '500 S Salisbury St',
  city: 'Raleigh',
  state: 'NC',
  zip: '27601',
  country: 'US',
  mapUrl: 'https://maps.example/raleigh',
  website: 'https://venue.example',
  parkingInfo: 'Nearby parking decks.',
  accessibilityInfo: 'Fully wheelchair accessible.',
  floorPlanUrls: [],
};

function event(slug: string) {
  return { name: slug === 'all-things-ai-2027' ? 'All Things AI 2027' : 'Another Event', venue };
}

async function renderVenue(slug: string) {
  prisma.event.findUnique.mockResolvedValue(event(slug));
  return renderToStaticMarkup(
    await VenuePage({ params: Promise.resolve({ eventSlug: slug }) }),
  );
}

describe('All Things AI 2027 venue page', () => {
  beforeEach(() => prisma.event.findUnique.mockReset());

  it('renders the selected venue hero and room-to-grow rendering with clear attribution', async () => {
    const html = await renderVenue('all-things-ai-2027');

    expect(html).toContain('raleigh-convention-center-night.webp');
    expect(html).toContain('Room to grow');
    expect(html).toContain('raleigh-room-to-grow.webp');
    expect(html).toContain('Red Hat Amphitheater');
    expect(html).toContain('Rendering: LMN Architects');
    expect(html).toContain('https://www.redhatamphitheater.com/about/relocation');
    expect(html).toContain('Photo: Bryan Regan/visitRaleigh.com');
  });

  it('keeps the All Things AI images off other event venue pages', async () => {
    const html = await renderVenue('another-event');

    expect(html).not.toContain('raleigh-convention-center-night.webp');
    expect(html).not.toContain('Room to grow');
    expect(html).not.toContain('raleigh-room-to-grow.webp');
    expect(html).not.toContain('downtown-raleigh-welcome-mural.webp');
  });
});
