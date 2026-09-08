/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindMany: vi.fn(),
  fetchDisplayMeetupEvents: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findMany: mocks.eventFindMany } },
}));

vi.mock('@/lib/meetup', () => ({
  fetchDisplayMeetupEvents: mocks.fetchDisplayMeetupEvents,
  MEETUP_GROUP_URL: 'https://www.meetup.com/example/',
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: ComponentProps<'a'>) =>
    createElement('a', { href, ...props }, children),
}));

import { EventsDirectory } from '@/components/events-directory';

type DirectoryEvent = {
  id: string;
  slug: string;
  name: string;
  status: 'PUBLISHED' | 'COMPLETED';
  startDate: Date;
  endDate: Date;
  eventType: 'CONFERENCE';
  websiteUrl: string;
  venue: null;
  _count: { registrations: number; sessions: number; tracks: number };
  sessions: [];
};

function cardByHref(markup: string, href: string): HTMLAnchorElement {
  const root = document.createElement('div');
  root.innerHTML = markup;
  const card = root.querySelector(`a[href="${href}"]`);
  expect(card, `expected a card with href=${href}`).toBeInstanceOf(
    HTMLAnchorElement
  );
  return card as HTMLAnchorElement;
}

async function renderDirectory(event: DirectoryEvent): Promise<string> {
  mocks.eventFindMany.mockResolvedValue([event]);
  return renderToStaticMarkup(await EventsDirectory());
}

describe('EventsDirectory EventCard pre-platform classifier (#1948)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchDisplayMeetupEvents.mockResolvedValue([]);
  });

  it('keeps an upcoming native event in-app even with zero counts and a websiteUrl', async () => {
    const event: DirectoryEvent = {
      id: 'evt-upcoming-zero-zero-url',
      slug: 'upcoming-zero-zero-url',
      name: 'Upcoming Zero Zero Conference',
      status: 'PUBLISHED',
      startDate: new Date(Date.now() - 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/upcoming',
      venue: null,
      _count: { registrations: 0, sessions: 0, tracks: 0 },
      sessions: [],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, '/events/upcoming-zero-zero-url');

    expect(card.hasAttribute('target')).toBe(false);
    expect(card.getAttribute('aria-label')).toBe(
      'Register: Upcoming Zero Zero Conference'
    );
    expect(card.innerHTML).not.toContain('https://example.test/upcoming');
  });

  it('still externalizes a published-but-past zero-count event with a websiteUrl', async () => {
    const event: DirectoryEvent = {
      id: 'evt-past-zero-zero-url',
      slug: 'past-zero-zero-url',
      name: 'Past Zero Zero Conference',
      status: 'PUBLISHED',
      startDate: new Date('2020-01-01T00:00:00.000Z'),
      endDate: new Date('2020-01-03T00:00:00.000Z'),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/past',
      venue: null,
      _count: { registrations: 0, sessions: 0, tracks: 0 },
      sessions: [],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, 'https://example.test/past');

    expect(card.getAttribute('target')).toBe('_blank');
    expect(card.getAttribute('rel')).toBe('noopener noreferrer');
    expect(card.getAttribute('aria-label')).toBe(
      'View Recap: Past Zero Zero Conference'
    );
  });

  it('keeps an upcoming event with real sessions native (no mutation of the upcoming conjunct can uniquely turn this red)', async () => {
    const event: DirectoryEvent = {
      id: 'evt-upcoming-with-sessions',
      slug: 'upcoming-with-sessions',
      name: 'Upcoming With Sessions Conference',
      status: 'PUBLISHED',
      startDate: new Date(Date.now() - 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/upcoming-sessions',
      venue: null,
      _count: { registrations: 0, sessions: 2, tracks: 0 },
      sessions: [],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, '/events/upcoming-with-sessions');

    expect(card.hasAttribute('target')).toBe(false);
    expect(card.getAttribute('aria-label')).toBe(
      'Register: Upcoming With Sessions Conference'
    );
  });

  it('does not externalize a past event that has native sessions even with a websiteUrl', async () => {
    const event: DirectoryEvent = {
      id: 'evt-past-with-sessions',
      slug: 'past-with-sessions',
      name: 'Past With Sessions Conference',
      status: 'COMPLETED',
      startDate: new Date('2020-06-01T00:00:00.000Z'),
      endDate: new Date('2020-06-03T00:00:00.000Z'),
      eventType: 'CONFERENCE',
      websiteUrl: 'https://example.test/legacy-but-native',
      venue: null,
      _count: { registrations: 0, sessions: 2, tracks: 0 },
      sessions: [],
    };

    const markup = await renderDirectory(event);
    const card = cardByHref(markup, '/events/past-with-sessions');

    expect(card.getAttribute('aria-label')).toBe(
      'View Event: Past With Sessions Conference'
    );
    expect(card.getAttribute('href')).toBe('/events/past-with-sessions');
    expect(card.getAttribute('href')).not.toBe(
      'https://example.test/legacy-but-native'
    );
  });
});
