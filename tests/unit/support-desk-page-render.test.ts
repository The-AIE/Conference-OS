/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCurrentSubject: vi.fn(),
  requireAdminOrDemoEvent: vi.fn(),
  eventFindUnique: vi.fn(),
  savedViewFindMany: vi.fn(),
  memberFindMany: vi.fn(),
  caseCount: vi.fn(),
  viewerFindMany: vi.fn(),
  ensureQueues: vi.fn(),
  loadOverview: vi.fn(),
  loadCaseList: vi.fn(),
  loadCsat: vi.fn(),
  renderToolbar: vi.fn(),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: React.ComponentProps<'a'>) =>
    createElement('a', { href, ...props }, children),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/lib/auth', () => ({
  getCurrentSubject: mocks.getCurrentSubject,
  requireAdminOrDemoEvent: mocks.requireAdminOrDemoEvent,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    supportSavedView: { findMany: mocks.savedViewFindMany },
    eventMember: { findMany: mocks.memberFindMany },
    supportCase: { count: mocks.caseCount },
    supportCaseViewer: { findMany: mocks.viewerFindMany },
  },
}));
vi.mock('@/lib/support/queues', () => ({
  ensureDefaultSupportQueues: mocks.ensureQueues,
}));
vi.mock('@/lib/support/queue-summary', () => ({
  loadSupportQueueOverview: mocks.loadOverview,
}));
vi.mock('@/lib/support/case-list-query', () => ({
  loadSupportCaseList: mocks.loadCaseList,
}));
vi.mock('@/lib/support/csat', () => ({ loadCsatRollup: mocks.loadCsat }));
vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/support/support-nav',
  () => ({ default: () => null }),
);
vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/support/queue-toolbar',
  () => ({
    default: (props: object) => {
      mocks.renderToolbar(props);
      return null;
    },
  }),
);

import SupportDeskPage from '../../src/app/(admin)/organizer/events/[slug]/support/page';

const now = new Date('2026-08-28T12:00:00.000Z');
const queue = {
  id: 'queue-1',
  name: 'General',
  slug: 'general',
  isDefault: true,
  slaMinutes: 60,
  inboundAddress: 'general@example.com',
  sortOrder: 10,
  openCount: 4,
  unassignedCount: 2,
  highUrgentCount: 1,
  breachedCount: 1,
};

describe('support desk rendered contracts (#1602)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdminOrDemoEvent.mockResolvedValue({ demo: false });
    mocks.getCurrentSubject.mockResolvedValue('clerk-1');
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      slug: 'ata',
      name: 'All Things AI',
    });
    mocks.savedViewFindMany.mockResolvedValue([]);
    mocks.memberFindMany.mockResolvedValue([]);
    mocks.caseCount.mockResolvedValue(1);
    mocks.viewerFindMany.mockResolvedValue([]);
    mocks.ensureQueues.mockResolvedValue({ created: 0, queues: [] });
    mocks.loadCsat.mockResolvedValue({ byQueue: [], byAssignee: [] });
    mocks.loadOverview.mockResolvedValue({
      queues: [queue],
      highPriorityCases: [
        {
          id: 'case-1',
          number: 42,
          subject: 'Sponsor needs help',
          status: 'OPEN',
          priority: 'URGENT',
          fromEmail: 'sponsor@example.com',
          fromName: 'Ada',
          createdAt: now,
          queueId: queue.id,
          queueName: queue.name,
          queueSlug: queue.slug,
          slaDueAt: now,
          breached: true,
        },
        {
          id: 'case-2',
          number: 43,
          subject: 'Pending sponsor follow-up',
          status: 'PENDING',
          priority: 'HIGH',
          fromEmail: 'pending@example.com',
          fromName: null,
          createdAt: now,
          queueId: queue.id,
          queueName: queue.name,
          queueSlug: queue.slug,
          slaDueAt: null,
          breached: false,
        },
      ],
    });
    mocks.loadCaseList.mockResolvedValue([
      {
        id: 'case-1',
        number: 42,
        subject: 'Sponsor needs help',
        status: 'OPEN',
        priority: 'URGENT',
        fromEmail: 'sponsor@example.com',
        fromName: 'Ada',
        assigneeClerkId: null,
        firstResponseAt: null,
        updatedAt: now,
        createdAt: now,
        tags: ['vip'],
        snoozedUntil: null,
        queue: { id: queue.id, name: queue.name, slug: queue.slug },
        _count: { messages: 2 },
      },
    ]);
  });

  it('renders the line-list queue metrics, bounded panel link, and Priority column/badges', async () => {
    const page = await SupportDeskPage({
      params: Promise.resolve({ slug: 'ata' }),
      searchParams: Promise.resolve({}),
    });
    const html = renderToStaticMarkup(page);
    const overviewNow = mocks.loadOverview.mock.calls[0][1];
    const listNow = mocks.loadCaseList.mock.calls[0][0].now;

    expect(listNow).toBe(overviewNow);
    expect(html).toContain('data-support-queue-layout="line-list"');
    expect(html).toContain('Unassigned');
    expect(html).toContain('High / urgent');
    expect(html).toContain('SLA breached');
    expect(html).toContain('<span class="sr-only">Open cases: </span>4');
    expect(html).toContain(
      '<span class="sr-only">Unassigned open cases: </span>2',
    );
    expect(html).toContain(
      '<span class="sr-only">High or urgent open cases: </span>1',
    );
    expect(html).toContain(
      '<span class="sr-only">SLA-breached cases: </span>1',
    );
    expect(html).toContain('priority=HIGH_OR_URGENT');
    expect(html).toContain('snoozed=all');
    expect(html).toMatch(
      /<th(?:(?!<\/th>)[\s\S])*Priority(?:(?!<\/th>)[\s\S])*<\/th>/,
    );
    expect(html).toContain('data-support-priority="URGENT"');
    expect(html).toContain('SLA paused');
  });

  it('names active filters instead of showing the onboarding empty state', async () => {
    mocks.loadCaseList.mockResolvedValue([]);
    mocks.caseCount.mockResolvedValue(3);

    const page = await SupportDeskPage({
      params: Promise.resolve({ slug: 'ata' }),
      searchParams: Promise.resolve({
        queue: 'general',
        priority: 'HIGH',
        sla: 'breached',
      }),
    });
    const html = renderToStaticMarkup(page);

    expect(html).toContain('No cases match the active filters');
    expect(html).toContain('Queue: General');
    expect(html).toContain('Priority: HIGH');
    expect(html).toContain('SLA: Breached');
    expect(html).not.toContain('No cases yet');
  });

  it('keeps a stale saved-view queue as a visible no-match filter', async () => {
    mocks.savedViewFindMany.mockResolvedValue([
      {
        id: 'view-stale',
        name: 'Retired queue',
        shared: false,
        filtersJson: { queue: 'retired-queue' },
        sortJson: {},
        ownerClerkId: 'clerk-1',
      },
    ]);

    const page = await SupportDeskPage({
      params: Promise.resolve({ slug: 'ata' }),
      searchParams: Promise.resolve({
        view: ['view-stale', 'ignored-view'],
      }),
    });
    const html = renderToStaticMarkup(page);
    const toolbarProps = mocks.renderToolbar.mock.calls[0][0];

    expect(mocks.loadCaseList).not.toHaveBeenCalled();
    expect(toolbarProps.currentViewId).toBe('view-stale');
    expect(toolbarProps.queueFilter).toBe('retired-queue');
    expect(html).toContain('No cases match the active filters');
    expect(html).toContain('Queue: retired-queue');
  });

  it('keeps an edited URL with an unknown queue as a visible no-match filter', async () => {
    const page = await SupportDeskPage({
      params: Promise.resolve({ slug: 'ata' }),
      searchParams: Promise.resolve({ queue: 'missing-queue' }),
    });
    const html = renderToStaticMarkup(page);
    const toolbarProps = mocks.renderToolbar.mock.calls[0][0];

    expect(mocks.loadCaseList).not.toHaveBeenCalled();
    expect(toolbarProps.currentViewId).toBeNull();
    expect(toolbarProps.queueFilter).toBe('missing-queue');
    expect(html).toContain('No cases match the active filters');
    expect(html).toContain('Queue: missing-queue');
  });
});
