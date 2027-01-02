/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { OnboardingPassCard } from '@/app/(public)/events/[eventSlug]/me/onboarding-pass';
import { buildOnboardingPassSummary } from '@/lib/attendee-onboarding';

function renderPass(timezone: string, startDate: Date | string, endDate: Date | string) {
  const event = { name: 'Example Conference', slug: 'example', startDate, endDate, timezone };
  const pass = buildOnboardingPassSummary({
    event,
    registration: {
      id: 'attendee', firstName: 'Test', lastName: 'Guest', email: 'guest@example.invalid',
      status: 'CONFIRMED', qrCode: 'example-code', emailVerifiedAt: null, phoneVerifiedAt: null,
    },
    ticketTypeName: 'General admission',
  });
  return renderToStaticMarkup(createElement(OnboardingPassCard, { pass }));
}

it('shows a single evening in Raleigh even when the end crosses midnight UTC', () => {
  const html = renderPass('America/New_York', new Date('2027-03-23T23:00:00Z'), new Date('2027-03-24T01:00:00Z'));
  expect(html).toContain('>March 23, 2027</dd>');
  expect(html).not.toContain('March 24');
});

it('shows two local days when both instants share a UTC date', () => {
  const html = renderPass('America/New_York', '2027-01-01T03:00:00Z', '2027-01-01T06:00:00Z');
  expect(html).toContain('>December 31, 2026 – January 1, 2027</dd>');
});

it('uses the configured zone east of UTC rather than assuming Eastern time', () => {
  const html = renderPass('Asia/Tokyo', '2026-12-31T15:30:00Z', '2026-12-31T18:00:00Z');
  expect(html).toContain('>January 1, 2027</dd>');
});

it('keeps the pass usable without guessing dates for an invalid event zone', () => {
  const html = renderPass('Unknown/Zone', '2027-01-01T03:00:00Z', '2027-01-01T06:00:00Z');
  expect(html).toContain('Check with the organizer for event dates.');
  expect(html).toContain('example-code');
});
