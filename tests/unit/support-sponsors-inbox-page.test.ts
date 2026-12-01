/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireHome: vi.fn(),
  caseFindMany: vi.fn(),
  unroutedFindMany: vi.fn(),
  eventFindMany: vi.fn(),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: React.ComponentProps<'a'>) =>
    createElement('a', { href, ...props }, children),
}));
vi.mock('@/lib/auth', () => ({
  requireAdminOrDemoSessionForOrganizerHome: mocks.requireHome,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    supportCase: { findMany: mocks.caseFindMany },
    unroutedInboundEmail: { findMany: mocks.unroutedFindMany },
    event: { findMany: mocks.eventFindMany },
  },
}));
vi.mock(
  '@/app/(admin)/organizer/events/[slug]/support/support-ui',
  () => ({
    SupportPriorityBadge: ({ priority }: { priority: string }) =>
      createElement('span', null, priority),
  }),
);
vi.mock(
  '@/app/(admin)/organizer/support/sponsors/needs-event-client',
  () => ({ default: () => null }),
);

import AllEventsSponsorsInboxPage from '@/app/(admin)/organizer/support/sponsors/page';

describe('All events — Sponsors inbox (#1745)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.caseFindMany.mockResolvedValue([]);
    mocks.unroutedFindMany.mockResolvedValue([]);
    mocks.eventFindMany.mockResolvedValue([]);
  });

  it('demo sessions query only demoMode events and never list live unrouted mail', async () => {
    mocks.requireHome.mockResolvedValue({ mode: 'demo', readOnly: true });
    const html = renderToStaticMarkup(
      await AllEventsSponsorsInboxPage(),
    );
    expect(mocks.caseFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          queue: { slug: 'sponsors' },
          event: { AND: [publicEventListingWhere(), { demoMode: true }] },
        },
      }),
    );
    expect(mocks.unroutedFindMany).not.toHaveBeenCalled();
    expect(mocks.eventFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: [publicEventListingWhere(), { demoMode: true }] },
      }),
    );
    expect(html).toContain('Demo Mode');
    expect(html).not.toContain('Needs event');
  });

  it('admin sessions query all Sponsors-queue cases without a demoMode filter', async () => {
    mocks.requireHome.mockResolvedValue({ mode: 'admin', readOnly: false });
    await AllEventsSponsorsInboxPage();
    expect(mocks.caseFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          queue: { slug: 'sponsors' },
          event: undefined,
        },
      }),
    );
    expect(mocks.unroutedFindMany).toHaveBeenCalled();
  });
});
