/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findUnique: mocks.eventFindUnique } },
}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));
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

import SaveTheDatePage from '../../src/app/(public)/events/[eventSlug]/save-the-date/page';

const params = Promise.resolve({ eventSlug: 'neutral-conf' });

function eventRow(status: string) {
  return {
    name: 'Neutral Conf',
    slug: 'neutral-conf',
    status,
    startDate: new Date('2027-04-12T16:00:00.000Z'),
    endDate: new Date('2027-04-14T16:00:00.000Z'),
    description: 'A conference.',
    timezone: 'America/New_York',
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
    venue: null,
  };
}

function expectPageLoadsStatus(): void {
  const query = mocks.eventFindUnique.mock.calls[0]?.[0] as {
    select?: { status?: unknown };
    omit?: { status?: unknown };
  };
  // The form decision reads `event.status`. A select that drops it, or an
  // omit of status, would make the mock's fixture unreachable in Prisma.
  expect(query?.select?.status).toBe(true);
  expect(query?.omit?.status).not.toBe(true);
}

describe('public save-the-date page', () => {
  beforeEach(() => vi.clearAllMocks());

  it('does not render the signup form for a DRAFT event', async () => {
    mocks.eventFindUnique.mockResolvedValue(eventRow('DRAFT'));

    const html = renderToStaticMarkup(await SaveTheDatePage({ params }));

    expectPageLoadsStatus();
    expect(html).not.toContain('<form');
    expect(html).not.toContain('std-email');
    expect(html).toContain('no longer accepting interest signups');
  });

  it.each(['COMING_SOON', 'PUBLISHED'] as const)(
    'renders the signup form for %s',
    async (status) => {
      mocks.eventFindUnique.mockResolvedValue(eventRow(status));

      const html = renderToStaticMarkup(await SaveTheDatePage({ params }));

      expectPageLoadsStatus();
      expect(html).toContain('<form');
      expect(html).toContain('std-email');
    },
  );
});
