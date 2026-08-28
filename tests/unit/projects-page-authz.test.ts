/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #972 round-2 review, HIGH finding: the Production Hub project pages called
 * the site-global `requireAdminOrDemoEvent` (admin|demo only) even though
 * the drawer's own server actions already enforce event-scoped
 * `tasks:view`/`tasks:manage` — an event OWNER/ADMIN member who passes the
 * event-workspace layout could never load the page itself. This is the
 * PAGE-level proof (the gate function's own authorization logic is proven
 * end-to-end against a mocked Clerk/Prisma in
 * tests/unit/event-member.test.ts's "requireEventScopedPageAccess" block);
 * here we prove the page WIRES that gate in — an OWNER member renders the
 * board/list, and a denied caller never reaches Prisma project/task/
 * milestone queries at all.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEventScopedPageAccess: vi.fn(),
  listEventMembers: vi.fn(),
  getCurrentUser: vi.fn(),
  eventFindUnique: vi.fn(),
  projectFindFirst: vi.fn(),
  projectFindMany: vi.fn(),
  taskFindMany: vi.fn(),
  milestoneFindMany: vi.fn(),
  taskGroupBy: vi.fn(),
  templateUpsert: vi.fn(),
  templateFindMany: vi.fn(),
  eventPlanFindUnique: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock('@/lib/event-member', () => ({
  requireEventScopedPageAccess: mocks.requireEventScopedPageAccess,
  listEventMembers: mocks.listEventMembers,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    project: { findFirst: mocks.projectFindFirst, findMany: mocks.projectFindMany },
    projectTask: { findMany: mocks.taskFindMany, groupBy: mocks.taskGroupBy },
    projectMilestone: { findMany: mocks.milestoneFindMany },
    projectTemplate: { upsert: mocks.templateUpsert, findMany: mocks.templateFindMany },
    eventPlan: { findUnique: mocks.eventPlanFindUnique },
  },
}));

vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-board-manager',
  () => ({
    default: (props: { readOnly: boolean; eventId: string; project: { name: string } }) =>
      createElement(
        'div',
        { 'data-testid': 'board' },
        `board:${props.eventId}:${props.project.name}:readOnly=${props.readOnly}`
      ),
  })
);

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/projects/projects-list-manager',
  () => ({
    default: (props: { readOnly: boolean; eventId: string }) =>
      createElement(
        'div',
        { 'data-testid': 'list' },
        `list:${props.eventId}:readOnly=${props.readOnly}`
      ),
  })
);

import ProjectPage from '../../src/app/(admin)/organizer/events/[slug]/projects/[projectId]/page';
import ProjectsPage from '../../src/app/(admin)/organizer/events/[slug]/projects/page';

const EVENT = {
  id: 'event_1',
  slug: 'acme-2027',
  name: 'Acme 2027',
  startDate: new Date('2027-06-01T00:00:00Z'),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eventFindUnique.mockResolvedValue(EVENT);
  mocks.listEventMembers.mockResolvedValue([]);
  mocks.getCurrentUser.mockResolvedValue({ id: 'user_own' });
  mocks.taskFindMany.mockResolvedValue([]);
  mocks.milestoneFindMany.mockResolvedValue([]);
  mocks.projectFindMany.mockResolvedValue([]);
  mocks.taskGroupBy.mockResolvedValue([]);
  mocks.templateUpsert.mockResolvedValue({});
  mocks.templateFindMany.mockResolvedValue([]);
  // #1363: ProjectPage now also loads the event's Playbook plan (if any) to
  // render alongside the board. These authz tests are indifferent to plan
  // content - no plan exists for the test event, matching
  // loadResolvedEventPlan's real not-found behavior.
  mocks.eventPlanFindUnique.mockResolvedValue(null);
});

describe('projects/[projectId]/page.tsx — event-scoped gate (round 2 HIGH finding)', () => {
  it('loads the board for an event OWNER who is NOT a site-global admin', async () => {
    mocks.requireEventScopedPageAccess.mockResolvedValue({
      mode: 'member',
      readOnly: false,
    });
    mocks.projectFindFirst.mockResolvedValue({
      id: 'project_1',
      name: 'Launch',
      description: null,
      status: 'ACTIVE',
    });

    const result = await ProjectPage({
      params: Promise.resolve({ slug: 'acme-2027', projectId: 'project_1' }),
      searchParams: Promise.resolve({}),
    });
    const markup = renderToStaticMarkup(result);

    expect(mocks.requireEventScopedPageAccess).toHaveBeenCalledWith(
      'acme-2027',
      'event_1',
      'tasks:view',
      'tasks:manage'
    );
    // The gate ran BEFORE the project/task queries.
    expect(
      mocks.requireEventScopedPageAccess.mock.invocationCallOrder[0]
    ).toBeLessThan(mocks.projectFindFirst.mock.invocationCallOrder[0]);
    expect(markup).toContain('board:event_1:Launch:readOnly=false');
  });

  it('marks the board read-only for a demo-preview session', async () => {
    mocks.requireEventScopedPageAccess.mockResolvedValue({
      mode: 'demo',
      readOnly: true,
    });
    mocks.projectFindFirst.mockResolvedValue({
      id: 'project_1',
      name: 'Launch',
      description: null,
      status: 'ACTIVE',
    });

    const result = await ProjectPage({
      params: Promise.resolve({ slug: 'acme-2027', projectId: 'project_1' }),
      searchParams: Promise.resolve({}),
    });
    const markup = renderToStaticMarkup(result);
    expect(markup).toContain('readOnly=true');
  });

  it('stops before any project/task query when the gate denies access', async () => {
    mocks.requireEventScopedPageAccess.mockRejectedValue(
      new Error('REDIRECT:/unauthorized')
    );

    await expect(
      ProjectPage({
        params: Promise.resolve({ slug: 'acme-2027', projectId: 'project_1' }),
        searchParams: Promise.resolve({}),
      })
    ).rejects.toThrow('REDIRECT:/unauthorized');
    expect(mocks.projectFindFirst).not.toHaveBeenCalled();
    expect(mocks.taskFindMany).not.toHaveBeenCalled();
  });

  it('returns not-found for an unknown event before ever calling the gate', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);

    await expect(
      ProjectPage({
        params: Promise.resolve({ slug: 'missing', projectId: 'project_1' }),
        searchParams: Promise.resolve({}),
      })
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.requireEventScopedPageAccess).not.toHaveBeenCalled();
  });
});

describe('projects/page.tsx (list) — event-scoped gate (round 2 HIGH finding)', () => {
  it('loads the project list for an event OWNER who is NOT a site-global admin', async () => {
    mocks.requireEventScopedPageAccess.mockResolvedValue({
      mode: 'member',
      readOnly: false,
    });

    const result = await ProjectsPage({
      params: Promise.resolve({ slug: 'acme-2027' }),
    });
    const markup = renderToStaticMarkup(result);

    expect(mocks.requireEventScopedPageAccess).toHaveBeenCalledWith(
      'acme-2027',
      'event_1',
      'tasks:view',
      'tasks:manage'
    );
    expect(markup).toContain('list:event_1:readOnly=false');
  });

  it('stops before any project query when the gate denies access', async () => {
    mocks.requireEventScopedPageAccess.mockRejectedValue(
      new Error('REDIRECT:/unauthorized')
    );

    await expect(
      ProjectsPage({ params: Promise.resolve({ slug: 'acme-2027' }) })
    ).rejects.toThrow('REDIRECT:/unauthorized');
    expect(mocks.projectFindMany).not.toHaveBeenCalled();
  });
});
