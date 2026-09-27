/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/** @vitest-environment jsdom */
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import { HeroSection } from '@/app/(public)/events/[eventSlug]/components/landing-sections/hero';
import type { EventLandingSectionsProps } from '@/app/(public)/events/[eventSlug]/components/landing-sections/_shared';

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    className,
    'data-testid': testId,
  }: {
    children?: ReactNode;
    href: string;
    className?: string;
    'data-testid'?: string;
  }) => createElement('a', { href, className, 'data-testid': testId }, children),
}));

const RESOLVED: EventLandingSectionsProps['resolved'] = {
  sections: [],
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

function props(overrides: Partial<EventLandingSectionsProps> = {}): EventLandingSectionsProps {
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

describe('hero "Add to calendar" link', () => {
  it.each(['orbit', 'broadside'] as const)('shows on %s when a calendar export exists', (visualTemplate) => {
    render(createElement(HeroSection, props({ calendarExportAvailable: true, visualTemplate })));
    expect(screen.getByTestId('event-hero-add-to-calendar').getAttribute('href')).toBe(
      '/events/devconf/save-the-date#add-to-calendar'
    );
  });

  it.each(['orbit', 'broadside'] as const)('is hidden on %s when no export exists (DRAFT)', (visualTemplate) => {
    render(createElement(HeroSection, props({ calendarExportAvailable: false, visualTemplate })));
    expect(screen.queryByTestId('event-hero-add-to-calendar')).toBeNull();
  });

  it('is hidden by default (availability must be passed explicitly)', () => {
    render(createElement(HeroSection, props()));
    expect(screen.queryByTestId('event-hero-add-to-calendar')).toBeNull();
  });
});
