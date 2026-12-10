/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { expect, it } from 'vitest';
import { render, screen } from '../helpers/component-render';
import { AttendeeOrganizationsMarquee } from '@/app/(public)/events/[eventSlug]/components/landing-sections/_shared';

it('renders allowed absolute and portable logos in the actual landing hero marquee', () => {
  const sources = ['https://images.unsplash.com/logo.png', '/org-marks/acme.svg?theme=dark#mark', '/uploads/same-origin.png'];
  render(createElement(AttendeeOrganizationsMarquee, {
    eventName: 'Conference', items: sources.map((imageUrl, i) => ({ name: `Company ${i}`, imageUrl, kind: 'company' as const })),
  }));
  const section = screen.getByTestId('attendee-orgs-marquee');
  expect(section.getAttribute('aria-label')).toBe('Organizations at Conference');
  const actual = Array.from(section.querySelectorAll('img'), image => image.getAttribute('src'));
  for (const source of sources) expect(actual).toContain(source);
});
