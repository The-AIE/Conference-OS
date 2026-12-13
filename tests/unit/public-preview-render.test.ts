/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import { PUBLIC_PREVIEW_BUDGETS } from '@/lib/public-preview-queries';
import { PastSpeakers } from '@/components/past-speakers';
import { EventLandingSections } from '@/app/(public)/events/[eventSlug]/components/event-landing-sections';
import type { EventLandingSectionsProps } from '@/app/(public)/events/[eventSlug]/components/landing-sections/_shared';
import { AttendeeOrganizationsMarquee } from '@/app/(public)/events/[eventSlug]/components/landing-sections/_shared';

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    className,
  }: {
    children?: ReactNode;
    href: string;
    className?: string;
  }) => createElement('a', { href, className }, children),
}));

const RESOLVED: EventLandingSectionsProps['resolved'] = {
  sections: ['schedule', 'speakers', 'sponsors', 'keynotes'],
  sectionEntries: [],
  heroHeadline: 'DevConf',
  heroSubhead: null,
  heroCtaLabel: null,
  heroCtaHref: null,
  aboutBody: null,
  logoUrl: null,
  heroImageUrl: null,
  heroVideoUrl: null,
  heroPosterUrl: null,
  accentColor: null,
  accentTextColor: '#ffffff',
};

function range<T>(count: number, make: (index: number) => T): T[] {
  return Array.from({ length: count }, (_, index) => make(index));
}

function landingProps(
  overrides: Partial<EventLandingSectionsProps> = {}
): EventLandingSectionsProps {
  return {
    eventSlug: 'devconf',
    eventId: 'evt-1',
    eventName: 'DevConf',
    resolved: RESOLVED,
    eventType: 'CONFERENCE',
    dateRange: 'September 1, 2026',
    eventFormatLabel: 'In person',
    venue: null,
    capacityAvailability: null,
    scheduleIsPublished: true,
    hasPublicScheduleContent: true,
    ticketSaleOpen: false,
    cfpOpen: false,
    scholarshipOpen: false,
    hasPublishedVolunteerNeeds: false,
    featuredSpeakers: [],
    featuredSessions: [],
    sponsorsByTier: [],
    tracks: [],
    tracksSectionTitle: 'Tracks',
    formatSessionTime: () => '10:00 AM',
    ...overrides,
  };
}

describe('public preview render budgets (#1698)', () => {
  it('renders 6 featured sessions and keeps the full-schedule destination', () => {
    render(
      createElement(
        EventLandingSections,
        landingProps({
          featuredSessions: range(
            PUBLIC_PREVIEW_BUDGETS.featuredSessions.shown,
            (i) => ({
              id: `s-${i}`,
              title: `Session ${i + 1}`,
              speakerName: `Speaker ${i + 1}`,
              description: null,
              startTime: new Date('2026-09-01T15:00:00.000Z'),
              track: null,
              room: null,
              virtualSession: null,
            })
          ),
        })
      )
    );
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(6);
    expect(
      screen.getByRole('link', { name: /view full schedule/i }).getAttribute('href')
    ).toBe('/events/devconf/schedule');
  });

  it('renders 8 featured speakers and keeps the speakers-directory destination', () => {
    render(
      createElement(
        EventLandingSections,
        landingProps({
          featuredSpeakers: range(
            PUBLIC_PREVIEW_BUDGETS.featuredSpeakers.shown,
            (i) => ({
              name: `Ada ${i + 1}`,
              photo: null,
              title: 'Engineer',
              company: 'Acme',
            })
          ),
        })
      )
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(8);
    expect(
      screen.getByRole('link', { name: /see all speakers/i }).getAttribute('href')
    ).toBe('/events/devconf/speakers');
  });

  it('renders 12 paid sponsors and 12 community partners with the sponsors listing link', () => {
    render(
      createElement(
        EventLandingSections,
        landingProps({
          sponsorsByTier: range(
            PUBLIC_PREVIEW_BUDGETS.paidSponsors.shown,
            (i) => ({
              id: `paid-${i}`,
              logoUrl: null,
              sponsor: { companyName: `Paid Co ${i + 1}`, logoUrl: null },
            })
          ),
          communityPartners: range(
            PUBLIC_PREVIEW_BUDGETS.communityPartners.shown,
            (i) => ({
              id: `cp-${i}`,
              companyName: `Partner ${i + 1}`,
              logoUrl: null,
              website: null,
            })
          ),
        })
      )
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(24);
    expect(
      screen.getByRole('link', { name: /our sponsors/i }).getAttribute('href')
    ).toBe('/events/devconf/sponsors');
  });

  it('renders 6 featured keynotes', () => {
    render(
      createElement(
        EventLandingSections,
        landingProps({
          keynotes: range(PUBLIC_PREVIEW_BUDGETS.featuredKeynotes.shown, (i) => ({
            id: `k-${i}`,
            title: `Keynote ${i + 1}`,
            speakerName: `Keynoter ${i + 1}`,
            speakerPhoto: null,
            speakerTitle: null,
            speakerCompany: null,
            description: null,
            videoUrl: null,
          })),
        })
      )
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    expect(screen.getByRole('heading', { name: /featured keynotes/i })).toBeTruthy();
  });

  it('renders 16 attendee organizations in the marquee', () => {
    render(
      createElement(AttendeeOrganizationsMarquee, {
        eventName: 'DevConf',
        items: range(
          PUBLIC_PREVIEW_BUDGETS.attendeeOrganizations.shown,
          (i) => ({
            name: `Org ${i + 1}`,
            imageUrl: `https://example.com/logo-${i}.png`,
            kind: 'company' as const,
          })
        ),
      })
    );
    expect(screen.getByTestId('attendee-orgs-marquee')).toBeTruthy();
    const uniqueAlts = new Set(
      screen
        .getAllByRole('img')
        .map((img) => img.getAttribute('alt'))
        .filter(Boolean)
    );
    expect(uniqueAlts.size).toBe(
      PUBLIC_PREVIEW_BUDGETS.attendeeOrganizations.shown
    );
  });

  it('renders 12 past speakers and preserves the view-all-speakers destination', () => {
    const { container } = render(
      createElement('div', null, [
        createElement(PastSpeakers, {
          key: 'grid',
          speakers: range(PUBLIC_PREVIEW_BUDGETS.pastSpeakers.shown, (i) => ({
            name: `Past ${i + 1}`,
            title: 'Speaker',
            company: 'Acme',
            photo: null,
            eventSlug: 'devconf-2025',
            sessionId: `ps-${i}`,
          })),
        }),
        createElement(
          'a',
          { key: 'all', href: '/speakers' },
          'View all speakers'
        ),
      ])
    );
    expect(container.querySelectorAll('a[href="/events/devconf-2025/schedule"]')).toHaveLength(
      12
    );
    expect(
      screen.getByRole('link', { name: /view all speakers/i }).getAttribute('href')
    ).toBe('/speakers');
  });
});

it.each(['orbit', 'broadside'] as const)('names the %s speaker collection without invalid DOM attributes', visualTemplate => {
  const { container } = render(createElement(EventLandingSections, landingProps({ visualTemplate, featuredSpeakers: [{ name: 'Ada', title: null, company: null, photo: null }], resolved: { ...RESOLVED, sections: ['speakers'] } })));
  expect(container.querySelector('ul[label]')).toBeNull();
  expect(screen.getByRole(visualTemplate === 'broadside' ? 'list' : 'region', { name: 'Featured speakers' })).toBeTruthy();
  expect(screen.getByRole('link', { name: /Ada/ }).getAttribute('href')).toBe('/events/devconf/speakers/ada');
});
