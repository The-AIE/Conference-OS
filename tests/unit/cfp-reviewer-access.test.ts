/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SNAPSHOT_ENV = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in SNAPSHOT_ENV)) delete process.env[key];
  }
  Object.assign(process.env, SNAPSHOT_ENV);
}

const mocks = {
  auth: vi.fn(),
  currentUser: vi.fn(),
  // Not exercised by any test in this file (every currentUser() mock here
  // resolves cleanly), but getEventMemberAccess() now shares auth.ts's
  // dedup-safe resolveClerkCurrentUser() retry (#920), which destructures
  // clerkClient from this mocked module unconditionally — vitest throws if
  // an accessed export isn't defined on the mock factory, even when the
  // code path that would call it never runs.
  getUserList: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
  readCfpReviewerSessionPayload: vi.fn(),
};

const memberMocks = {
  findFirst: vi.fn(),
  findMany: vi.fn(async (...args: unknown[]) => {
    const row = await memberMocks.findFirst(...args);
    return row ? [row] : [];
  }),
  update: vi.fn(),
  updateMany: vi.fn(),
};

vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
  clerkClient: async () => ({
    users: { getUserList: mocks.getUserList },
  }),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    cfpReviewer: {
      findFirst: mocks.findFirst,
      update: mocks.update,
    },
    eventMember: {
      findFirst: memberMocks.findFirst,
      findMany: memberMocks.findMany,
      update: memberMocks.update,
      updateMany: memberMocks.updateMany,
    },
  },
}));

vi.mock('@/lib/cfp-reviewer-session-server', () => ({
  readCfpReviewerSessionPayload: () => mocks.readCfpReviewerSessionPayload(),
}));

async function freshAccess() {
  vi.resetModules();
  return import('../../src/lib/cfp-reviewer-access');
}

function verifiedUser(
  id: string,
  email: string,
  role?: string
) {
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

describe('getEventCfpReviewerAccess', () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    mocks.findFirst.mockReset();
    mocks.update.mockReset();
    mocks.readCfpReviewerSessionPayload.mockReset();
    memberMocks.findFirst.mockReset();
    memberMocks.update.mockReset();
    process.env.CLERK_SECRET_KEY = 'sk_test_live_configured_key';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_live_configured_key';
    mocks.update.mockResolvedValue({});
    mocks.readCfpReviewerSessionPayload.mockResolvedValue(null);
    memberMocks.findFirst.mockResolvedValue(null);
    memberMocks.update.mockResolvedValue({});
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it('returns admin when publicMetadata.role is admin', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_admin' });
    mocks.currentUser.mockResolvedValue(
      verifiedUser('user_admin', 'admin@example.com', 'admin')
    );

    const { getEventCfpReviewerAccess } = await freshAccess();
    await expect(getEventCfpReviewerAccess('event_1')).resolves.toEqual({
      role: 'admin',
      clerkUserId: 'user_admin',
    });
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it('returns reviewer when assigned by clerkUserId (ACTIVE)', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_rev' });
    mocks.currentUser.mockResolvedValue(
      verifiedUser('user_rev', 'rev@example.com')
    );
    mocks.findFirst.mockResolvedValue({
      id: 'cr_1',
      clerkUserId: 'user_rev',
      status: 'ACTIVE',
    });

    const { getEventCfpReviewerAccess } = await freshAccess();
    await expect(getEventCfpReviewerAccess('event_1')).resolves.toEqual({
      role: 'reviewer',
      clerkUserId: 'user_rev',
      reviewerId: 'cr_1',
      via: 'clerk',
    });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('returns reviewer and auto-links when assigned by verified email (unlinked)', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_new' });
    mocks.currentUser.mockResolvedValue(
      verifiedUser('user_new', 'invited@example.com')
    );
    mocks.findFirst.mockResolvedValue({
      id: 'cr_invite',
      clerkUserId: null,
      status: 'INVITED',
    });

    const { getEventCfpReviewerAccess } = await freshAccess();
    await expect(getEventCfpReviewerAccess('event_1')).resolves.toEqual({
      role: 'reviewer',
      clerkUserId: 'user_new',
      reviewerId: 'cr_invite',
      via: 'clerk',
    });
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'cr_invite' },
      data: { clerkUserId: 'user_new', status: 'ACTIVE' },
    });
  });

  it('returns null when assignment is REMOVED (status != REMOVED filter)', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_rev' });
    mocks.currentUser.mockResolvedValue(
      verifiedUser('user_rev', 'rev@example.com')
    );
    // Query excludes REMOVED — findFirst returns null.
    mocks.findFirst.mockResolvedValue(null);

    const { getEventCfpReviewerAccess } = await freshAccess();
    await expect(getEventCfpReviewerAccess('event_1')).resolves.toBeNull();
    expect(mocks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          eventId: 'event_1',
          status: { not: 'REMOVED' },
        }),
      })
    );
  });

  it('returns null when user is unassigned', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_stranger' });
    mocks.currentUser.mockResolvedValue(
      verifiedUser('user_stranger', 'stranger@example.com')
    );
    mocks.findFirst.mockResolvedValue(null);

    const { getEventCfpReviewerAccess } = await freshAccess();
    await expect(getEventCfpReviewerAccess('event_1')).resolves.toBeNull();
  });

  it('grants reviewer via EventMember when no CfpReviewer row (#446 bridge)', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_em' });
    mocks.currentUser.mockResolvedValue(
      verifiedUser('user_em', 'em@example.com')
    );
    mocks.findFirst.mockResolvedValue(null);
    memberMocks.findFirst.mockResolvedValue({
      id: 'em_rev',
      role: 'REVIEWER',
      userId: 'user_em',
      status: 'ACTIVE',
    });

    const { getEventCfpReviewerAccess } = await freshAccess();
    await expect(getEventCfpReviewerAccess('event_1')).resolves.toEqual({
      role: 'reviewer',
      clerkUserId: 'user_em',
      reviewerId: 'em_rev',
      via: 'clerk',
    });
  });

  it('returns null when logged out and no magic session', async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const { getEventCfpReviewerAccess } = await freshAccess();
    await expect(getEventCfpReviewerAccess('event_1')).resolves.toBeNull();
    expect(mocks.readCfpReviewerSessionPayload).toHaveBeenCalled();
  });

  it('returns magic-session reviewer when cookie matches event', async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.readCfpReviewerSessionPayload.mockResolvedValue({
      rid: 'cr_ext',
      eid: 'event_1',
      jti: 'jti_1',
      iat: Date.now(),
      kind: 'session',
    });
    mocks.findFirst.mockResolvedValue({
      id: 'cr_ext',
      status: 'ACTIVE',
    });

    const { getEventCfpReviewerAccess } = await freshAccess();
    await expect(getEventCfpReviewerAccess('event_1')).resolves.toEqual({
      role: 'reviewer',
      clerkUserId: 'cfp_ext_cr_ext',
      reviewerId: 'cr_ext',
      via: 'magic',
    });
  });

  it('returns null when Clerk is not configured and no magic session', async () => {
    process.env.CLERK_SECRET_KEY = 'placeholder';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'placeholder';

    const { getEventCfpReviewerAccess } = await freshAccess();
    await expect(getEventCfpReviewerAccess('event_1')).resolves.toBeNull();
  });
});

describe('normalizeCfpReviewerEmail', () => {
  it('trims and lowercases', async () => {
    const { normalizeCfpReviewerEmail } = await freshAccess();
    expect(normalizeCfpReviewerEmail('  Ada@Example.COM ')).toBe(
      'ada@example.com'
    );
  });
});
