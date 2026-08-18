/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { ORGANIZER_NAV_REGISTRATIONS } from '../../src/app/(admin)/organizer/_nav/generated';
import type { OrganizerNavRegistration } from '../../src/app/(admin)/organizer/_nav/types';

// Guards the auto-discovered organizer nav (issue #254). The de-hot must be
// behavior-preserving: same tabs, same order, same active-state semantics as
// the former hand-maintained navItems array in layout.tsx.

const sorted = [...ORGANIZER_NAV_REGISTRATIONS].sort((a, b) => a.order - b.order);

// The exact sidebar the inline list produced, in order.
const EXPECTED: Array<{ name: string; segment: string; isRoot?: boolean }> = [
  { name: 'Overview', segment: '', isRoot: true },
  { name: 'Activity', segment: 'activity' },
  { name: 'Traffic', segment: 'traffic' },
  { name: 'Schedule', segment: 'schedule' },
  { name: 'Offsite', segment: 'offsite-events' },
  { name: 'Tickets', segment: 'tickets' },
  { name: 'Invites', segment: 'invites' },
  { name: 'CFP', segment: 'cfp' },
  { name: 'CRM', segment: 'crm' },
  { name: 'Session Reviews', segment: 'reviews' },
  { name: 'Pull Quotes', segment: 'pull-quotes' },
  { name: 'Speaker Cards', segment: 'speaker-cards' },
  { name: 'Recap', segment: 'recap' },
  { name: 'Scholarships', segment: 'scholarships' },
  { name: 'Media', segment: 'media' },
  { name: 'Media partners', segment: 'media-partners' },
  { name: 'CE readiness', segment: 'ce-readiness' },
  { name: 'Attendance', segment: 'attendance' },
  { name: 'Volunteers', segment: 'volunteers' },
  { name: 'Sponsors', segment: 'sponsorship' },
  { name: 'Partners', segment: 'community-partners' },
  { name: 'Budget', segment: 'expenses' },
  { name: 'Vendors', segment: 'vendors' },
  { name: 'Revenue', segment: 'revenue' },
  { name: 'Check-in', segment: 'checkin' },
  { name: 'People', segment: 'segments' },
  { name: 'Messaging', segment: 'messaging' },
  { name: 'Support', segment: 'support' },
  { name: 'Moderation', segment: 'moderation' },
  { name: 'Promotions', segment: 'promotions' },
  { name: 'Reports', segment: 'reports' },
  // ESP removed from organizer nav (#728) — admin-only under Site Admin.
  { name: 'Virtual', segment: 'virtual' },
  // Integrations removed from organizer Operations nav (#730) — admin-only hub.
  { name: 'Settings', segment: 'settings' },
  { name: 'Projects', segment: 'projects' },
  // #832: per-event public-header nav override editor.
  { name: 'Navigation', segment: 'navigation' },
];

// Mirror of layout.tsx's active-state logic, kept in sync deliberately so the
// test fails if the semantics drift.
function computeActive(reg: OrganizerNavRegistration, pathname: string, base: string): boolean {
  const selfActive = reg.isRoot
    ? pathname === base
    : pathname.includes(`/${reg.segment}`);
  const extraActive = reg.matchSegments?.some((seg) => pathname.includes(seg)) ?? false;
  return selfActive || extraActive;
}

describe('organizer nav registry', () => {
  it('discovers exactly the expected tabs in the expected order', () => {
    expect(sorted.map((r) => r.name)).toEqual(EXPECTED.map((e) => e.name));
    expect(sorted.map((r) => r.segment)).toEqual(EXPECTED.map((e) => e.segment));
  });

  it('does not surface ESP in the organizer event sidebar (#728)', () => {
    expect(sorted.map((r) => r.segment)).not.toContain('esp');
    expect(sorted.map((r) => r.name)).not.toContain('ESP');
  });

  it('marks only the Overview tab as root', () => {
    const roots = sorted.filter((r) => r.isRoot);
    expect(roots.map((r) => r.name)).toEqual(['Overview']);
  });

  it('has a unique, strictly ascending order and a valid icon per tab', () => {
    const orders = sorted.map((r) => r.order);
    expect(new Set(orders).size).toBe(orders.length);
    for (let i = 1; i < orders.length; i += 1) {
      expect(orders[i]).toBeGreaterThan(orders[i - 1]);
    }
    for (const reg of sorted) {
      // lucide-react icons are forwardRef components (objects), not plain
      // functions — assert it's a renderable component type.
      expect(reg.icon).toBeTruthy();
      expect(['function', 'object']).toContain(typeof reg.icon);
    }
  });

  it('builds hrefs the same way the layout does', () => {
    const base = '/organizer/events/my-event';
    const hrefs = sorted.map((r) => (r.isRoot ? base : `${base}/${r.segment}`));
    expect(hrefs[0]).toBe(base); // Overview → event root, no trailing segment
    expect(hrefs).toContain(`${base}/expenses`); // Budget
    expect(hrefs).toContain(`${base}/vendors`); // Vendors
    expect(hrefs).toContain(`${base}/revenue`); // Revenue
    expect(hrefs).toContain(`${base}/sponsorship`); // Sponsors
  });

  it('reproduces the former active-state semantics', () => {
    const base = '/organizer/events/my-event';
    const overview = sorted.find((r) => r.name === 'Overview')!;
    const schedule = sorted.find((r) => r.name === 'Schedule')!;
    const tickets = sorted.find((r) => r.name === 'Tickets')!;
    const reviews = sorted.find((r) => r.name === 'Session Reviews')!;
    const budget = sorted.find((r) => r.name === 'Budget')!;

    // Overview: active on exact base and on /analytics, not on a sibling tab.
    expect(computeActive(overview, base, base)).toBe(true);
    expect(computeActive(overview, `${base}/analytics`, base)).toBe(true);
    expect(computeActive(overview, `${base}/schedule`, base)).toBe(false);

    // Segment tabs: active when the path includes their segment.
    expect(computeActive(schedule, `${base}/schedule`, base)).toBe(true);
    expect(computeActive(schedule, `${base}/tickets`, base)).toBe(false);
    expect(computeActive(budget, `${base}/expenses`, base)).toBe(true);

    // Tickets stays active on sibling ticketing routes (registrations, discount codes).
    expect(computeActive(tickets, `${base}/tickets`, base)).toBe(true);
    expect(computeActive(tickets, `${base}/registrations`, base)).toBe(true);
    expect(computeActive(tickets, `${base}/discount-codes`, base)).toBe(true);
    expect(computeActive(tickets, `${base}/schedule`, base)).toBe(false);

    // Session Reviews is a first-class sidebar tab.
    expect(computeActive(reviews, `${base}/reviews`, base)).toBe(true);
    expect(computeActive(reviews, `${base}/cfp`, base)).toBe(false);
  });
});
