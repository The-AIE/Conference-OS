/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1598: listCrmPeople's fallback (pre-contact-spine) path silently dropped
 * rows beyond a hardcoded per-table cap (2,000, later 5,000) when unioning
 * Registration/CfpSubmission/Sponsor/Vendor/VolunteerSignup. This suite
 * proves two things the review flagged as unresolved:
 *   1. Paging past that old cap loses zero rows and never repeats one.
 *   2. If a source table ever does hit the (much larger) safety ceiling,
 *      the result says so via `truncated` instead of staying silent.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

type RegRow = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  organization: string | null;
};

const mocks = vi.hoisted(() => ({
  registrations: [] as RegRow[],
}));

vi.mock('@/lib/crm/contact-spine', () => ({
  // No organization configured — forces the fallback-only path so this
  // suite can isolate the fallback pagination/truncation behavior without
  // also having to model the contact-spine tables.
  getSiteOrganizationId: vi.fn(async () => null),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    registration: {
      findMany: vi.fn(async () => mocks.registrations),
    },
    cfpSubmission: { findMany: vi.fn(async () => []) },
    eventSponsor: { findMany: vi.fn(async () => []) },
    vendor: { findMany: vi.fn(async () => []) },
    volunteerSignup: { findMany: vi.fn(async () => []) },
    crmTagAssignment: { findMany: vi.fn(async () => []) },
    crmTask: { groupBy: vi.fn(async () => []) },
  },
}));

import { listCrmPeople } from '@/lib/crm/local';

function makeRegistrations(count: number): RegRow[] {
  const rows: RegRow[] = [];
  for (let i = 0; i < count; i++) {
    const padded = String(i).padStart(6, '0');
    rows.push({
      id: `reg-${padded}`,
      firstName: 'Attendee',
      lastName: padded,
      email: `attendee-${padded}@example.com`,
      organization: null,
    });
  }
  return rows;
}

describe('listCrmPeople fallback pagination (#1598)', () => {
  beforeEach(() => {
    mocks.registrations = [];
  });

  it('walks every row past the old 2,000-row cap exactly once, with no silent drop', async () => {
    const total = 2_600;
    mocks.registrations = makeRegistrations(total);

    const seen = new Set<string>();
    let cursor: string | null | undefined = undefined;
    let pages = 0;
    do {
      const result = await listCrmPeople('evt-1', 'evt-slug', {
        cursor,
        limit: 100,
      });
      expect(result.truncated).toBe(false);
      for (const person of result.people) {
        expect(seen.has(person.id)).toBe(false); // no row repeated across pages
        seen.add(person.id);
      }
      cursor = result.nextCursor;
      pages += 1;
      expect(pages).toBeLessThan(100); // guard against an infinite loop bug
    } while (cursor);

    expect(seen.size).toBe(total); // no row silently dropped
  });

  it('sets truncated=true and never throws when a source table exceeds the safety ceiling', async () => {
    // One over the ceiling used inside listCrmPeople's fallback guard.
    mocks.registrations = makeRegistrations(25_001);

    const result = await listCrmPeople('evt-1', 'evt-slug', { limit: 50 });

    expect(result.truncated).toBe(true);
    // Still returns a valid, usable page — truncation is reported, not fatal.
    expect(result.people.length).toBeGreaterThan(0);
  });

  it(
    'does not flag truncated for a source table landing EXACTLY on the ' +
      'ceiling (#1598 review round 2, Codex note: off-by-one false positive)',
    async () => {
      mocks.registrations = makeRegistrations(25_000);

      const result = await listCrmPeople('evt-1', 'evt-slug', { limit: 50 });

      expect(result.truncated).toBe(false);
    },
  );

  it('does not flag truncated for an ordinary, well-under-ceiling event', async () => {
    mocks.registrations = makeRegistrations(25);

    const result = await listCrmPeople('evt-1', 'evt-slug', { limit: 50 });

    expect(result.truncated).toBe(false);
    expect(result.people).toHaveLength(25);
    expect(result.nextCursor).toBeNull();
  });
});
