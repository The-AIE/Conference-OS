/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn(), query: '' }));
const push = nav.push;
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.query),
}));
// Server actions pull in Prisma and auth; the table never calls them here.
vi.mock('@/app/(public)/events/[eventSlug]/scholarships/actions', () => ({}));

import ScholarshipManagementClient from '../../src/app/(admin)/organizer/events/[slug]/scholarships/scholarships-client';

const app = {
  id: 'app_1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  phone: null,
  organization: 'Analytical Engines',
  homeState: 'NC',
  category: 'STUDENT',
  categoryDetail: null,
  status: 'PENDING' as const,
  createdAt: new Date('2026-11-01T12:00:00.000Z'),
  careerSituation: 'A'.repeat(60),
  whyAttending: 'B'.repeat(60),
  linkedinUrl: null,
  xHandle: null,
  referredBy: null,
  reviewedBy: null,
  reviewNotes: null,
  discountCodeId: null,
  affiliateOrganizationId: null,
  approvedTicketTypeId: null,
  registrationId: null,
  eventId: 'evt_1',
  updatedAt: new Date('2026-11-01T12:00:00.000Z'),
  selfIdGender: null,
  selfIdRaceEthnicity: null,
  selfIdDisability: null,
  employmentStatus: null,
};

describe('scholarship organizer filters', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    push.mockReset();
    nav.query = '';
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const props = () => ({
          eventId: 'evt_1',
          eventName: 'Test Conf',
          applications: [app],
          totalCount: 1,
          pageSize: 20,
          currentPage: 1,
          stats: { pending: 1, approved: 0, denied: 0, total: 1 },
          selfIdReporting: {
            gender: [],
            raceEthnicity: [],
            disability: [],
            employment: [],
          },
          currentFilters: {
            status: 'ALL',
            category: 'ALL',
            location: 'ALL',
            sort: 'createdAt_desc',
          },
          ticketTypes: [],
          affiliateOrganizations: [],
          scholarshipDenialDiscountPercent: null,
  });

  async function renderList() {
    await act(async () => {
      root.render(createElement(ScholarshipManagementClient, props()));
    });
  }

  async function selectFirstRow() {
    const rowCheckbox = container.querySelector(
      'tbody input[type="checkbox"]'
    ) as HTMLInputElement;
    await act(async () => {
      rowCheckbox.click();
    });
    expect(container.textContent).toContain('1 selected');
  }

  it('clears the bulk selection when the location filter changes', async () => {
    await renderList();

    await selectFirstRow();

    const location = container.querySelector(
      '#scholarship-filter-location'
    ) as HTMLSelectElement;
    expect(location.textContent).toContain('North Carolina');
    await act(async () => {
      location.value = 'NC';
      location.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(push).toHaveBeenCalledWith(expect.stringContaining('location=NC'));
    expect(container.textContent).not.toContain('1 selected');
  });

  it('clears the bulk selection when the page, sort or history changes the URL', async () => {
    nav.query = 'page=1';
    await renderList();
    await selectFirstRow();

    // Pagination (or Back/Forward) changes the query without going through
    // a filter handler.
    nav.query = 'page=2';
    await renderList();
    expect(container.textContent).not.toContain('1 selected');

    // Returning to the original view does not resurrect the old selection.
    nav.query = 'page=1';
    await renderList();
    expect(container.textContent).not.toContain('1 selected');
  });
});
