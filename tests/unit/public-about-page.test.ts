/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const findFirst = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({
  prisma: { organization: { findFirst } },
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children?: React.ReactNode;
  }) => React.createElement('a', { href, ...props }, children),
}));

import AboutPage from '@/app/(public)/about/page';

describe('public About page content', () => {
  beforeEach(() => {
    findFirst.mockReset();
  });

  it('renders the configured organization and no photo gallery', async () => {
    findFirst.mockResolvedValue({
      name: 'Example Conf',
      tagline: 'A conference for Example City',
      blurb: 'Builders meet once a year.',
      location: 'Example City',
      contactEmail: null,
      featuredEvent: {
        name: 'Example Conf 2027',
        slug: 'example-conf-2027',
        startDate: new Date('2027-04-18T12:00:00.000Z'),
        endDate: new Date('2027-04-20T22:00:00.000Z'),
        description: 'Talks and workshops.',
        venue: { name: 'Example Hall', city: 'Example City' },
      },
    });

    const html = renderToStaticMarkup(await AboutPage());

    expect(html).toContain('About Example Conf');
    expect(html).toContain('A conference for Example City');
    expect(html).toContain('Example Conf 2027');
    expect(html).toContain('Example Hall, Example City');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('Room to grow');
  });

  it('describes the platform when no organization is configured', async () => {
    findFirst.mockResolvedValue(null);

    const html = renderToStaticMarkup(await AboutPage());

    expect(html).toContain('About ConferenceOS');
    expect(html).toContain('Events organized with clarity');
    expect(html).toContain('ConferenceOS gives organizers one place');
    expect(html).not.toContain('<img');
  });
});
