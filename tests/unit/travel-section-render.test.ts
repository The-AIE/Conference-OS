/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #9 — the public Travel section renders hotel blocks, transit info, and
 * (reused, not duplicated) venue parking info, and renders NOTHING when
 * there is no data at all — matching the "sections without data never show
 * placeholders" rule the other landing sections follow.
 */

import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import { sanitizeTravelContent } from '@/lib/event-travel-content';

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

const { TravelSection } = await import(
  '../../src/app/(public)/events/[eventSlug]/components/landing-sections/travel'
);

// #9 round 2 review, blocking finding 5: the booking CTA now goes through
// the shared, contrast-aware `PrimaryCta` (same component TicketsSection
// etc. use), which needs a `resolved` config to compute a WCAG-AA text
// color against the event's accent — this fixture stands in for that.
const RESOLVED = {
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
  accentTextColor: '#ffffff' as const,
};

describe('TravelSection (#9)', () => {
  it('renders nothing when there are no hotels, no transit info, and no parking info', () => {
    const { container } = render(
      createElement(TravelSection, {
        eventSlug: 'devconf',
        resolved: RESOLVED,
        travelContent: sanitizeTravelContent(null),
        venueParkingInfo: null,
      })
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('travel-section')).toBeNull();
  });

  it('renders a hotel card with name, rate, deadline, and a booking link', () => {
    const travelContent = sanitizeTravelContent({
      hotels: [
        {
          name: 'Marriott Marquis',
          rate: '$189/night + tax',
          bookingDeadline: '2026-09-30',
          bookingUrl: 'https://example.com/book',
        },
      ],
    });
    render(
      createElement(TravelSection, {
        eventSlug: 'devconf',
        resolved: RESOLVED,
        travelContent,
        venueParkingInfo: null,
      })
    );

    expect(screen.getByText('Marriott Marquis')).toBeTruthy();
    expect(screen.getByText('$189/night + tax')).toBeTruthy();
    expect(screen.getByText(/Book by/)).toBeTruthy();
    // Accessible name is disambiguated per-hotel (round 2 review finding);
    // the visible label stays "Book now".
    const link = screen.getByRole('link', {
      name: 'Book now at Marriott Marquis',
    });
    expect(link.textContent).toBe('Book now');
    expect(link.getAttribute('href')).toBe('https://example.com/book');
  });

  it('gives two hotel booking links distinct accessible names', () => {
    const travelContent = sanitizeTravelContent({
      hotels: [
        { name: 'Marriott Marquis', bookingUrl: 'https://example.com/a' },
        { name: 'Overflow Inn', bookingUrl: 'https://example.com/b' },
      ],
    });
    render(
      createElement(TravelSection, {
        eventSlug: 'devconf',
        resolved: RESOLVED,
        travelContent,
        venueParkingInfo: null,
      })
    );
    expect(
      screen.getByRole('link', { name: 'Book now at Marriott Marquis' })
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Book now at Overflow Inn' })
    ).toBeTruthy();
  });

  it('omits the booking link when the hotel has no bookingUrl', () => {
    const travelContent = sanitizeTravelContent({
      hotels: [{ name: 'No Link Inn' }],
    });
    render(
      createElement(TravelSection, {
        eventSlug: 'devconf',
        resolved: RESOLVED,
        travelContent,
        venueParkingInfo: null,
      })
    );
    expect(
      screen.queryByRole('link', { name: 'Book now at No Link Inn' })
    ).toBeNull();
  });

  it('renders transit info as its own block', () => {
    const travelContent = sanitizeTravelContent({
      transitInfo: 'Fly into SFO, then take BART.',
    });
    render(
      createElement(TravelSection, {
        eventSlug: 'devconf',
        resolved: RESOLVED,
        travelContent,
        venueParkingInfo: null,
      })
    );
    expect(screen.getByText('Airport & transit')).toBeTruthy();
    expect(screen.getByText('Fly into SFO, then take BART.')).toBeTruthy();
  });

  it('renders parking from venueParkingInfo (reused venue data) and links to the venue page', () => {
    render(
      createElement(TravelSection, {
        eventSlug: 'devconf',
        resolved: RESOLVED,
        travelContent: sanitizeTravelContent(null),
        venueParkingInfo: 'Self-park garage on 4th St, $22/day.',
      })
    );
    expect(screen.getByText('Parking')).toBeTruthy();
    expect(screen.getByText('Self-park garage on 4th St, $22/day.')).toBeTruthy();
    const venueLink = screen.getByRole('link', {
      name: /Full venue details/,
    });
    expect(venueLink.getAttribute('href')).toBe('/events/devconf/venue');
  });
});
