/** @vitest-environment jsdom */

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

import { createElement, type ComponentType, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({
  requireEventScopedPageAccess: vi.fn(),
  hasDemoPreviewViewAccess: vi.fn(),
  listEventMembers: vi.fn(),
  getCurrentUser: vi.fn(),
  resolveClerkAdminRole: vi.fn(),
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
  resolveClerkAdminRole: mocks.resolveClerkAdminRole,
}));

vi.mock('@/lib/event-member', () => ({
  requireEventScopedPageAccess: mocks.requireEventScopedPageAccess,
  hasDemoPreviewViewAccess: mocks.hasDemoPreviewViewAccess,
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

vi.mock('next/navigation', () => ({
  notFound: mocks.notFound,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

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

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/projects/actions',
  () => ({
    createProjectAction: vi.fn(),
    setProjectStatusAction: vi.fn(),
  })
);

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/projects/playbook-actions',
  () => ({
    createProjectFromPlaybookAction: vi.fn(),
    previewPlaybookAction: vi.fn(),
  })
);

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
    default: (props: {
      readOnly: boolean;
      eventId: string;
      canAccessTeamPage: boolean;
    }) =>
      createElement(
        'div',
        { 'data-testid': 'list' },
        `list:${props.eventId}:readOnly=${props.readOnly}:canAccessTeamPage=${props.canAccessTeamPage}`
      ),
  })
);

import ProjectPage from '../../src/app/(admin)/organizer/events/[slug]/projects/[projectId]/page';
import ProjectsPage from '../../src/app/(admin)/organizer/events/[slug]/projects/page';
import type { ProjectRow } from '../../src/app/(admin)/organizer/events/[slug]/projects/projects-list-manager';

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
  mocks.resolveClerkAdminRole.mockResolvedValue({
    status: 'ok',
    userId: 'user_own',
    role: 'attendee',
  });
  mocks.hasDemoPreviewViewAccess.mockResolvedValue(false);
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

  it('grants Team-page access for a site-global admin (demo inactive)', async () => {
    mocks.requireEventScopedPageAccess.mockResolvedValue({
      mode: 'member',
      readOnly: false,
    });
    mocks.resolveClerkAdminRole.mockResolvedValue({
      status: 'ok',
      role: 'admin',
      userId: 'u',
    });
    mocks.hasDemoPreviewViewAccess.mockResolvedValue(false);

    const result = await ProjectsPage({
      params: Promise.resolve({ slug: 'acme-2027' }),
    });
    const markup = renderToStaticMarkup(result);
    expect(markup).toContain('canAccessTeamPage=true');
  });

  it('grants Team-page access when demo-preview view access is active', async () => {
    mocks.requireEventScopedPageAccess.mockResolvedValue({
      mode: 'member',
      readOnly: false,
    });
    mocks.resolveClerkAdminRole.mockResolvedValue({
      status: 'ok',
      role: 'attendee',
      userId: 'u',
    });
    mocks.hasDemoPreviewViewAccess.mockResolvedValue(true);

    const result = await ProjectsPage({
      params: Promise.resolve({ slug: 'acme-2027' }),
    });
    const markup = renderToStaticMarkup(result);
    expect(markup).toContain('canAccessTeamPage=true');
    expect(mocks.hasDemoPreviewViewAccess).toHaveBeenCalledWith(EVENT.id);
  });

  it('denies Team-page access for the real EventMember ADMIN persona', async () => {
    // Exact global Clerk role of the E2E `event_admin` persona (#1907):
    // site-global `"attendee"`, not `undefined`. The pre-existing OWNER
    // test above is a related but NOT equivalent page-wiring scenario
    // (event-scoped list access ≠ Team-page grant).
    mocks.requireEventScopedPageAccess.mockResolvedValue({
      mode: 'member',
      readOnly: false,
    });
    mocks.resolveClerkAdminRole.mockResolvedValue({
      status: 'ok',
      role: 'attendee',
      userId: 'u',
    });
    mocks.hasDemoPreviewViewAccess.mockResolvedValue(false);

    const result = await ProjectsPage({
      params: Promise.resolve({ slug: 'acme-2027' }),
    });
    const markup = renderToStaticMarkup(result);
    expect(markup).toContain('canAccessTeamPage=false');
    expect(mocks.hasDemoPreviewViewAccess).toHaveBeenCalledWith(EVENT.id);
  });

  it('fail-closes Team-page access on a transient identity-provider error', async () => {
    mocks.requireEventScopedPageAccess.mockResolvedValue({
      mode: 'member',
      readOnly: false,
    });
    mocks.resolveClerkAdminRole.mockResolvedValue({
      status: 'transient_error',
    });
    mocks.hasDemoPreviewViewAccess.mockResolvedValue(false);

    const result = await ProjectsPage({
      params: Promise.resolve({ slug: 'acme-2027' }),
    });
    const markup = renderToStaticMarkup(result);
    expect(markup).toContain('canAccessTeamPage=false');
  });
});

describe('projects-list-manager.tsx — Team link follows canAccessTeamPage', () => {
  const slug = 'acme-2027';
  type ListManagerProps = {
    eventId: string;
    slug: string;
    readOnly: boolean;
    canAccessTeamPage: boolean;
    projects: ProjectRow[];
  };
  let ProjectsListManager: ComponentType<ListManagerProps>;

  beforeAll(async () => {
    const mod = (await vi.importActual(
      '../../src/app/(admin)/organizer/events/[slug]/projects/projects-list-manager'
    )) as { default: ComponentType<ListManagerProps> };
    ProjectsListManager = mod.default;
  });

  const baseProps: Omit<ListManagerProps, 'canAccessTeamPage'> = {
    eventId: 'event_1',
    slug,
    readOnly: false,
    projects: [],
  };

  it('renders the Team link when canAccessTeamPage is true', () => {
    render(
      createElement(ProjectsListManager, {
        ...baseProps,
        canAccessTeamPage: true,
      })
    );
    const teamLink = screen.getByRole('link', { name: /team/i });
    expect(teamLink.getAttribute('href')).toBe(
      `/organizer/events/${slug}/projects/team`
    );
  });

  it('omits the Team link from the DOM when canAccessTeamPage is false', () => {
    render(
      createElement(ProjectsListManager, {
        ...baseProps,
        canAccessTeamPage: false,
      })
    );
    expect(screen.queryByRole('link', { name: /team/i })).toBeNull();
  });
});
