/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScholarshipApplicationDetail } from '../../src/app/(admin)/organizer/events/[slug]/scholarships/scholarships-client';

const CLIENT_PATH =
  'src/app/(admin)/organizer/events/[slug]/scholarships/scholarships-client.tsx';

function sampleApp(overrides: Partial<Parameters<typeof ScholarshipApplicationDetail>[0]['app']> = {}) {
  return {
    id: 'app_1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    phone: '555-0100',
    organization: 'Analytical Engines',
    homeState: 'NC',
    category: 'STUDENT',
    categoryDetail: 'CS undergrad',
    status: 'PENDING' as const,
    createdAt: new Date('2026-03-01T12:00:00.000Z'),
    careerSituation: 'Final-year CS student focused on AI systems.',
    whyAttending: 'Want to learn from practitioners building production agents.',
    linkedinUrl: 'https://linkedin.com/in/ada',
    xHandle: 'adalovelace',
    referredBy: 'Charles Babbage',
    reviewedBy: null,
    reviewNotes: 'Strong essay; waitlist if full.',
    discountCodeId: null,
    affiliateOrganizationId: null,
    approvedTicketTypeId: null,
    registrationId: null,
    eventId: 'evt_1',
    updatedAt: new Date('2026-03-01T12:00:00.000Z'),
    selfIdGender: null,
    selfIdRaceEthnicity: null,
    selfIdDisability: null,
    employmentStatus: null,
    ...overrides,
  };
}

describe('ScholarshipApplicationDetail', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('surfaces essays, contact, category, and notes for organizer review', async () => {
    const app = sampleApp();

    await act(async () => {
      root.render(createElement(ScholarshipApplicationDetail, { app }));
    });

    const detail = container.querySelector('[data-testid="scholarship-detail-app_1"]');
    expect(detail).not.toBeNull();
    const text = container.textContent || '';

    expect(text).toContain('Career situation');
    expect(text).toContain(app.careerSituation);
    expect(text).toContain('Why attending');
    expect(text).toContain(app.whyAttending);
    expect(text).toContain('Phone');
    expect(text).toContain('555-0100');
    expect(text).toContain('LinkedIn');
    expect(text).toContain('https://linkedin.com/in/ada');
    expect(text).toContain('Category');
    expect(text).toContain('Student');
    expect(text).toContain('CS undergrad');
    expect(text).toContain('Review notes');
    expect(text).toContain('Strong essay; waitlist if full.');
    expect(text).toContain('Referred by');
    expect(text).toContain('Charles Babbage');
    expect(text).toContain('Lives in');
    expect(text).toContain('North Carolina');

    const linkedIn = container.querySelector(
      'a[href="https://linkedin.com/in/ada"]'
    ) as HTMLAnchorElement | null;
    expect(linkedIn).not.toBeNull();
    expect(linkedIn?.target).toBe('_blank');
  });

  it('renders em dash placeholders for empty optional fields', async () => {
    await act(async () => {
      root.render(
        createElement(ScholarshipApplicationDetail, {
          app: sampleApp({
            phone: null,
            linkedinUrl: null,
            xHandle: null,
            categoryDetail: null,
            organization: null,
            homeState: null,
            referredBy: null,
            reviewNotes: null,
            reviewedBy: null,
          }),
        })
      );
    });

    expect(container.textContent).toContain('Phone');
    expect(container.textContent).toContain('—');
    expect(container.querySelector('a[href]')).toBeNull();
  });

  it('shows self-ID / employment only in reviewer detail (not public listing columns)', async () => {
    await act(async () => {
      root.render(
        createElement(ScholarshipApplicationDetail, {
          app: sampleApp({
            selfIdGender: 'prefer_not_to_say',
            employmentStatus: 'student',
          }),
        })
      );
    });

    const selfId = container.querySelector(
      '[data-testid="scholarship-selfid-app_1"]'
    );
    expect(selfId).not.toBeNull();
    expect(selfId?.textContent).toMatch(/Prefer not to say/);
    expect(selfId?.textContent).toMatch(/Student/);
    expect(selfId?.textContent).toMatch(/reporting only/i);
  });
});

describe('scholarship organizer table expand wiring', () => {
  it('adds View/Hide expand controls and detail panel in the client table', () => {
    const source = readFileSync(join(process.cwd(), CLIENT_PATH), 'utf8');

    expect(source).toContain('expandedIds');
    expect(source).toContain('toggleExpanded');
    expect(source).toContain("isExpanded ? 'Hide' : 'View'");
    expect(source).toContain('ScholarshipApplicationDetail');
    expect(source).toContain('careerSituation');
    expect(source).toContain('whyAttending');
    expect(source).toContain('linkedinUrl');
    expect(source).toContain('reviewNotes');
    expect(source).toContain('aria-expanded={isExpanded}');
  });
});
