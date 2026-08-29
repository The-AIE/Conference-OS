/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1250 review round 2 MUST-FIX: the organizer CRM person page called
 * requireAdminOrDemoEvent and then ignored the returned mode, so a
 * demo-preview session (no authenticated admin) could load and render
 * persisted CrmContactEnrichment — including LinkedIn URLs.
 *
 * These tests pin the denial: demo mode must never call enrichment loaders
 * and must never mount the enrichment panel, even when a contact with
 * enrichment data is available. An empty incidental result is not enough.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdminOrDemoEvent: vi.fn(),
  eventFindUnique: vi.fn(),
  eventMemberFindMany: vi.fn(),
  resolveCrmSubject: vi.fn(),
  loadCrmSubjectEnrichment: vi.fn(),
  buildSubjectTimeline: vi.fn(),
  listSupportHistoryForCrmSubject: vi.fn(),
  resolveEmailsForEventSponsor: vi.fn(),
  listDeliverablesForSubject: vi.fn(),
  deliverableProgress: vi.fn(),
  getContactEnrichmentView: vi.fn(),
  resolveContactIdForSubjectEmail: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/auth', () => ({
  requireAdminOrDemoEvent: mocks.requireAdminOrDemoEvent,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    eventMember: { findMany: mocks.eventMemberFindMany },
  },
}));

vi.mock('@/lib/crm/subject-bundle', () => ({
  loadCrmSubjectEnrichment: mocks.loadCrmSubjectEnrichment,
  buildSubjectTimeline: mocks.buildSubjectTimeline,
}));

vi.mock('@/lib/crm/subject', () => ({
  resolveCrmSubject: mocks.resolveCrmSubject,
}));

vi.mock('@/lib/crm/local-core', () => ({
  CRM_PIPELINE_STAGES: ['LEAD', 'QUALIFIED'],
  CRM_ROLE_LABELS: {
    SPEAKER: 'Speaker',
    PARTNER: 'Partner',
    EVENT_SPONSOR: 'Sponsor',
  },
}));

vi.mock('@/lib/crm/deliverables', () => ({
  listDeliverablesForSubject: mocks.listDeliverablesForSubject,
  deliverableProgress: mocks.deliverableProgress,
}));

vi.mock('@/lib/support/crm-history', () => ({
  listSupportHistoryForCrmSubject: mocks.listSupportHistoryForCrmSubject,
  resolveEmailsForEventSponsor: mocks.resolveEmailsForEventSponsor,
}));

vi.mock('@/lib/crm/enrichment', () => ({
  getContactEnrichmentView: mocks.getContactEnrichmentView,
  resolveContactIdForSubjectEmail: mocks.resolveContactIdForSubjectEmail,
}));

vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));
vi.mock('next/link', () => ({
  default: (props: { href: string; children: React.ReactNode }) =>
    createElement('a', { href: props.href }, props.children),
}));

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/subject-panel',
  () => ({
    default: () => createElement('div', { 'data-testid': 'subject-panel' }),
  }),
);

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/support-history',
  () => ({
    default: () => createElement('div', { 'data-testid': 'support-history' }),
  }),
);

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/deliverables-panel',
  () => ({
    default: () =>
      createElement('div', { 'data-testid': 'deliverables-panel' }),
  }),
);

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/enrichment-panel',
  () => ({
    default: (props: {
      contactId: string;
      sideBySide: Array<{ field: string; enriched: string | null }>;
    }) => {
      const linkedIn = props.sideBySide.find((r) => r.field === 'linkedInUrl');
      return createElement(
        'div',
        {
          'data-testid': 'enrichment-panel',
          'data-contact-id': props.contactId,
          'data-linkedin': linkedIn?.enriched ?? '',
        },
        `enrichment-panel:${props.contactId}:${linkedIn?.enriched ?? ''}`,
      );
    },
  }),
);

import CrmSubjectPage from '../../src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/page';

const ENRICHMENT_VIEW = {
  contactId: 'contact_secret',
  entered: {
    companyName: 'Acme Inc',
    jobTitle: 'Engineer',
  },
  enrichment: {
    companyName: 'Acme Incorporated',
    jobTitle: 'Senior Engineer',
    linkedInUrl: 'https://linkedin.com/in/secret-person',
    companySize: '51-200',
    industry: 'Technology',
    provider: 'fixture',
    fetchedAt: new Date('2026-08-09T12:00:00.000Z'),
    confidence: 0.5,
  },
  sideBySide: [
    {
      field: 'companyName',
      label: 'Company',
      entered: 'Acme Inc',
      enriched: 'Acme Incorporated',
    },
    {
      field: 'jobTitle',
      label: 'Job title',
      entered: 'Engineer',
      enriched: 'Senior Engineer',
    },
    {
      field: 'linkedInUrl',
      label: 'LinkedIn',
      entered: null,
      enriched: 'https://linkedin.com/in/secret-person',
    },
  ],
};

function seedHappyPathMocks() {
  mocks.eventFindUnique.mockResolvedValue({
    id: 'evt_1',
    slug: 'demo-event',
    name: 'Demo Event',
  });
  mocks.resolveCrmSubject.mockResolvedValue({
    kind: 'SPEAKER',
    id: 'spk_1',
    name: 'Bob Builder',
    email: 'bob@acme.com',
    organization: 'Acme',
    roles: ['SPEAKER'],
    extra: {},
  });
  mocks.loadCrmSubjectEnrichment.mockResolvedValue({
    notes: [],
    tasks: [],
    tags: [],
  });
  mocks.buildSubjectTimeline.mockResolvedValue([]);
  mocks.listSupportHistoryForCrmSubject.mockResolvedValue([]);
  mocks.eventMemberFindMany.mockResolvedValue([]);
  mocks.listDeliverablesForSubject.mockResolvedValue([]);
  mocks.deliverableProgress.mockReturnValue({ label: '0/0', done: 0, total: 0 });
  // If either resolver is called, enrichment WOULD be available — that is
  // exactly the leak under test. Demo mode must never reach these.
  mocks.resolveContactIdForSubjectEmail.mockResolvedValue('contact_secret');
  mocks.getContactEnrichmentView.mockResolvedValue(ENRICHMENT_VIEW);
}

beforeEach(() => {
  vi.clearAllMocks();
  seedHappyPathMocks();
});

describe('CRM subject page — demo mode withholds enrichment (#1250 round 2)', () => {
  it('does not resolve contact or load enrichment when access.mode is demo', async () => {
    mocks.requireAdminOrDemoEvent.mockResolvedValue({
      mode: 'demo',
      readOnly: true,
    });

    const result = await CrmSubjectPage({
      params: Promise.resolve({
        slug: 'demo-event',
        kind: 'SPEAKER',
        id: 'spk_1',
      }),
    });
    const markup = renderToStaticMarkup(result);

    // Denial, not incidental emptiness: resolvers that would surface the
    // LinkedIn URL were never invoked.
    expect(mocks.resolveContactIdForSubjectEmail).not.toHaveBeenCalled();
    expect(mocks.getContactEnrichmentView).not.toHaveBeenCalled();
    expect(markup).not.toContain('enrichment-panel');
    expect(markup).not.toContain('contact_secret');
    expect(markup).not.toContain('linkedin.com/in/secret-person');
    // Page still renders the subject shell so demo UI showcase works.
    expect(markup).toContain('Bob Builder');
    expect(markup).toContain('subject-panel');
  });

  it('loads and renders enrichment for a real admin session', async () => {
    mocks.requireAdminOrDemoEvent.mockResolvedValue({
      mode: 'admin',
      readOnly: false,
    });

    const result = await CrmSubjectPage({
      params: Promise.resolve({
        slug: 'demo-event',
        kind: 'SPEAKER',
        id: 'spk_1',
      }),
    });
    const markup = renderToStaticMarkup(result);

    expect(mocks.resolveContactIdForSubjectEmail).toHaveBeenCalledWith(
      'bob@acme.com',
    );
    expect(mocks.getContactEnrichmentView).toHaveBeenCalledWith('contact_secret');
    expect(markup).toContain('enrichment-panel:contact_secret:');
    expect(markup).toContain('https://linkedin.com/in/secret-person');
  });
});
