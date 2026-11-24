/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ReactElement } from 'react';
import { EventStatus } from '@prisma/client';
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

import { acceptsSaveTheDateSignups } from '@/lib/save-the-date-availability';
import { ScheduleComingSoon } from '@/components/schedule-coming-soon';
import TracksIndexPage from '../../src/app/(public)/events/[eventSlug]/tracks/page';

// Every EventStatus value must be listed here. A new enum value fails this
// test until its save-the-date behavior is decided.
const EXPECTED: Record<EventStatus, boolean> = {
  DRAFT: true,
  COMING_SOON: true,
  PUBLISHED: true,
  CANCELLED: false,
  COMPLETED: false,
};

describe('acceptsSaveTheDateSignups', () => {
  it('covers every EventStatus value', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.values(EventStatus).sort());
  });

  it.each(Object.values(EventStatus))('decides %s', (status) => {
    expect(acceptsSaveTheDateSignups(status)).toBe(EXPECTED[status]);
  });

  it('fails closed when the status is missing', () => {
    expect(acceptsSaveTheDateSignups(undefined)).toBe(false);
    expect(acceptsSaveTheDateSignups(null)).toBe(false);
  });
});

describe('public tracks index coming-soon state', () => {
  beforeEach(() => vi.clearAllMocks());

  it("passes the event's lifecycle status to ScheduleComingSoon", async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt',
      name: 'Neutral Conf',
      slug: 'neutral-conf',
      status: 'DRAFT',
      scheduleStatus: 'DRAFT',
      tracks: [],
    });

    const result = (await TracksIndexPage({
      params: Promise.resolve({ eventSlug: 'neutral-conf' }),
    })) as ReactElement<{ eventName: string; eventSlug: string; status: string }>;

    expect(result.type).toBe(ScheduleComingSoon);
    expect(result.props).toEqual({
      eventName: 'Neutral Conf',
      eventSlug: 'neutral-conf',
      status: 'DRAFT',
    });
    // The tracks index loads the event with `include` and no top-level
    // `select`, so `status` is returned. If it ever narrows to a `select`, it
    // must name `status`, or the link silently disappears.
    const query = mocks.eventFindUnique.mock.calls[0][0];
    if ('select' in query) {
      expect(query.select).toMatchObject({ status: true });
    } else {
      expect(query).toHaveProperty('include');
    }
  });
});
