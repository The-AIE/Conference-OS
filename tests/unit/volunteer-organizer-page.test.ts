/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  needFindMany: vi.fn(),
  pageAccess: vi.fn(),
  memberAction: vi.fn(),
  getProgram: vi.fn(),
  listRoster: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    volunteerNeed: { findMany: mocks.needFindMany },
  },
}));

vi.mock('@/lib/event-member', () => ({
  requireEventScopedPageAccess: mocks.pageAccess,
  requireEventMemberAction: mocks.memberAction,
}));

vi.mock('@/lib/volunteer-program-service', () => ({
  getOrganizerVolunteerProgram: mocks.getProgram,
  listVolunteerRoster: mocks.listRoster,
  saveVolunteerProgram: vi.fn(),
  createVolunteerWaiverDraft: vi.fn(),
  approveVolunteerWaiverVersion: vi.fn(),
  selectCurrentVolunteerWaiverVersion: vi.fn(),
  getOrganizerVolunteerProfile: vi.fn(),
  updateOrganizerVolunteerProfile: vi.fn(),
  setVolunteerProfileStatus: vi.fn(),
  grantVolunteerBenefit: vi.fn(),
  setVolunteerBenefitStatus: vi.fn(),
  exportVolunteerRoster: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import VolunteersPage from '../../src/app/(admin)/organizer/events/[slug]/volunteers/page';

const SECRET = 'database password=secret-do-not-render';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event_1',
    slug: 'summit',
    name: 'Summit',
    timezone: 'America/New_York',
  });
  mocks.needFindMany.mockResolvedValue([]);
  mocks.pageAccess.mockResolvedValue({ mode: 'member', readOnly: false });
  mocks.memberAction.mockResolvedValue({
    clerkUserId: 'clerk_owner',
    kind: 'member',
  });
  mocks.getProgram.mockResolvedValue({
    ok: true,
    value: {
      enabled: true,
      signupOpen: true,
      deadline: new Date('2027-06-15T13:00:00.000Z'),
      intro: 'Loaded intro',
      eligibility: 'Organizers review each application.',
      interests: [],
      benefits: [],
      waiverRequired: false,
      currentWaiverVersionId: null,
      persisted: true,
      versions: [],
    },
  });
  mocks.listRoster.mockResolvedValue({
    ok: true,
    value: { page: 1, pageSize: 50, total: 0, profiles: [] },
  });
});

async function html() {
  return renderToStaticMarkup(
    await VolunteersPage({ params: Promise.resolve({ slug: 'summit' }) }),
  );
}

describe('organizer volunteers page', () => {
  it('loads the program with the server actor and serializes the deadline', async () => {
    const markup = await html();
    expect(mocks.pageAccess).toHaveBeenCalledWith(
      'summit',
      'event_1',
      'event:manage',
      'event:manage',
    );
    expect(mocks.memberAction).toHaveBeenCalledWith('event_1', 'event:manage');
    expect(mocks.getProgram).toHaveBeenCalledWith('event_1', { id: 'clerk_owner' });
    expect(mocks.listRoster).toHaveBeenCalledWith(
      'event_1',
      { page: 1, pageSize: 50 },
      { id: 'clerk_owner' },
    );
    expect(markup).toContain('Loaded intro');
    expect(markup).toContain('2027-06-15T09:00');
    expect(markup).toContain('Published needs');
    expect(markup).not.toContain(SECRET);
  });

  it('does not query the program in demo preview', async () => {
    mocks.pageAccess.mockResolvedValue({ mode: 'demo', readOnly: true });
    mocks.getProgram.mockRejectedValue(new Error(SECRET));
    const markup = await html();
    expect(mocks.memberAction).not.toHaveBeenCalled();
    expect(mocks.getProgram).not.toHaveBeenCalled();
    expect(mocks.listRoster).not.toHaveBeenCalled();
    expect(markup).toContain('Demo preview does not read');
    expect(markup).toContain('alex.example@example.test');
    expect(markup).not.toContain(SECRET);
    expect(markup).not.toContain('Loaded intro');
  });

  it('fails closed without rendering a thrown database message', async () => {
    mocks.getProgram.mockRejectedValue(new Error(SECRET));
    const markup = await html();
    expect(markup).toContain('Volunteer interest could not be loaded.');
    expect(markup).not.toContain(SECRET);
    expect(markup).not.toContain('Loaded intro');
  });

  it('does not read the program when the member check returns no actor', async () => {
    mocks.memberAction.mockResolvedValue(null);
    const markup = await html();
    expect(mocks.getProgram).not.toHaveBeenCalled();
    expect(mocks.listRoster).not.toHaveBeenCalled();
    expect(markup).toContain('Volunteer interest could not be loaded.');
  });
});
