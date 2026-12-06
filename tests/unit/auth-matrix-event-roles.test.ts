/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1610 Wave 1: OWNER / ADMIN / REVIEWER event-scoped authorization through
 * the real requireEventMemberAction / eventMemberAllows / authorizeEventMember
 * chain. READ_ONLY and STAFF are not EventMember roles and are out of scope.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  currentUser: vi.fn(),
  getUserList: vi.fn(),
  eventMemberFindFirst: vi.fn(),
  eventMemberFindMany: vi.fn(async (...args: unknown[]) => {
    const row = await mocks.eventMemberFindFirst(...args);
    return row ? [row] : [];
  }),
  eventMemberUpdate: vi.fn(),
}));

// clerkClient must be defined on this mock even though no test here throws
// from currentUser() (so the dedup-safe retry path in resolveClerkAdminRole
// is never actually exercised) — auth.ts destructures clerkClient off this
// module at call time (#920), and vitest's mocked ES modules throw on
// destructuring an export the mock factory doesn't define, regardless of
// whether it's ever invoked.
vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
  clerkClient: async () => ({
    users: { getUserList: mocks.getUserList },
  }),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    eventMember: {
      findFirst: mocks.eventMemberFindFirst,
      findMany: mocks.eventMemberFindMany,
      update: mocks.eventMemberUpdate,
    },
  },
}));

import {
  eventMemberAllows,
  requireEventMemberAction,
} from '@/lib/event-member';

function verifiedUser(id: string, email: string, role?: string) {
  return {
    id,
    publicMetadata: role ? { role } : {},
    primaryEmailAddressId: 'em_1',
    emailAddresses: [
      {
        id: 'em_1',
        emailAddress: email,
        verification: { status: 'verified' },
      },
    ],
  };
}

function actAsEventMember(
  userId: string,
  email: string,
  role: 'OWNER' | 'ADMIN' | 'REVIEWER'
) {
  mocks.auth.mockResolvedValue({ userId });
  mocks.currentUser.mockResolvedValue(verifiedUser(userId, email));
  mocks.eventMemberFindFirst.mockResolvedValue({
    id: `em_${role.toLowerCase()}`,
    role,
    userId,
    status: 'ACTIVE',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CLERK_SECRET_KEY = 'sk_test_live_configured_key';
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_live_configured_key';
  mocks.eventMemberUpdate.mockResolvedValue({});
});

describe('event-scoped role matrix (#1610 Wave 1)', () => {
  it('OWNER: event:manage, cfp:approve, reports:view through the real action gate', async () => {
    actAsEventMember('user_owner', 'owner@example.com', 'OWNER');

    const manage = await requireEventMemberAction('event_1', 'event:manage');
    expect(manage).toEqual(
      expect.objectContaining({
        kind: 'member',
        eventMemberRole: 'OWNER',
        clerkUserId: 'user_owner',
      })
    );
    expect(eventMemberAllows(manage, 'event:manage')).toBe(true);
    expect(eventMemberAllows(manage, 'cfp:approve')).toBe(true);
    expect(eventMemberAllows(manage, 'reports:view')).toBe(true);
    expect(eventMemberAllows(manage, 'cfp:review')).toBe(true);
    expect(eventMemberAllows(manage, 'tasks:manage')).toBe(true);

    const approve = await requireEventMemberAction('event_1', 'cfp:approve');
    expect(approve?.eventMemberRole).toBe('OWNER');
  });

  it('ADMIN: same event-manage surface as OWNER (no owner-only billing/role-grant split exists)', async () => {
    actAsEventMember('user_admin', 'admin-member@example.com', 'ADMIN');

    const manage = await requireEventMemberAction('event_1', 'event:manage');
    expect(manage).toEqual(
      expect.objectContaining({
        kind: 'member',
        eventMemberRole: 'ADMIN',
      })
    );
    expect(eventMemberAllows(manage, 'event:manage')).toBe(true);
    expect(eventMemberAllows(manage, 'cfp:approve')).toBe(true);
    expect(eventMemberAllows(manage, 'reports:export')).toBe(true);
    expect(eventMemberAllows(manage, 'organizer:admin')).toBe(false);
  });

  it('REVIEWER: CFP review surfaces only — event:manage and cfp:approve are denied', async () => {
    actAsEventMember('user_rev', 'rev@example.com', 'REVIEWER');

    const review = await requireEventMemberAction('event_1', 'cfp:review');
    expect(review).toEqual(
      expect.objectContaining({
        kind: 'member',
        eventMemberRole: 'REVIEWER',
      })
    );
    expect(eventMemberAllows(review, 'cfp:review')).toBe(true);
    expect(eventMemberAllows(review, 'reviewer:queue')).toBe(true);
    expect(eventMemberAllows(review, 'event:manage')).toBe(false);
    expect(eventMemberAllows(review, 'cfp:approve')).toBe(false);
    expect(eventMemberAllows(review, 'organizer:view')).toBe(false);
    expect(eventMemberAllows(review, 'reports:view')).toBe(false);

    const manage = await requireEventMemberAction('event_1', 'event:manage');
    expect(manage).toBeNull();
    const approve = await requireEventMemberAction('event_1', 'cfp:approve');
    expect(approve).toBeNull();
  });

  it('no EventMember row (attendee-shaped caller) is fail-closed', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_attendee' });
    mocks.currentUser.mockResolvedValue(
      verifiedUser('user_attendee', 'ada@example.com', 'attendee')
    );
    mocks.eventMemberFindFirst.mockResolvedValue(null);

    const access = await requireEventMemberAction('event_1', 'event:manage');
    expect(access).toBeNull();
    expect(mocks.eventMemberFindFirst).toHaveBeenCalled();
  });
});
