/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SNAPSHOT_ENV = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in SNAPSHOT_ENV)) delete process.env[key];
  }
  Object.assign(process.env, SNAPSHOT_ENV);
}

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  currentUser: vi.fn(),
  getUserList: vi.fn(),
  readDemoSessionCookies: vi.fn(),
}));

vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
  clerkClient: async () => ({
    users: { getUserList: mocks.getUserList },
  }),
}));

vi.mock('@/lib/demo-mode-session-server', () => ({
  readDemoSessionCookies: mocks.readDemoSessionCookies,
}));

async function freshAuth() {
  vi.resetModules();
  return import('../../src/lib/auth');
}

/**
 * #1174/#1175: an authenticated-but-unauthorized user hit /sign-in, which —
 * because Clerk sees a live session — immediately bounces them back via
 * redirect_url, looping forever. Both guards must send that case to
 * /unauthorized instead; /sign-in must only ever be reached when there is
 * genuinely no session at all.
 */
describe('redirect loop fix (#1174, #1175)', () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    mocks.readDemoSessionCookies.mockReset();
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });
    process.env.CLERK_SECRET_KEY = 'sk_test_live_configured_key';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_live_configured_key';
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  describe('requireAdminOrDemoSessionForOrganizerHome (#1174)', () => {
    it('signed-in non-admin goes to /unauthorized, not /sign-in', async () => {
      mocks.auth.mockResolvedValue({ userId: 'user_attendee' });
      mocks.currentUser.mockResolvedValue({
        id: 'user_attendee',
        publicMetadata: { role: 'attendee' },
      });
      const { requireAdminOrDemoSessionForOrganizerHome } = await freshAuth();
      await expect(
        requireAdminOrDemoSessionForOrganizerHome()
      ).rejects.toMatchObject({
        digest: expect.stringContaining('/unauthorized'),
      });
    });

    it('unauthenticated visitor still goes to /sign-in', async () => {
      mocks.auth.mockResolvedValue({ userId: null });
      mocks.currentUser.mockResolvedValue(null);
      const { requireAdminOrDemoSessionForOrganizerHome } = await freshAuth();
      await expect(
        requireAdminOrDemoSessionForOrganizerHome()
      ).rejects.toMatchObject({
        digest: expect.stringContaining('/sign-in'),
      });
    });

    it('admin still gets full access', async () => {
      mocks.auth.mockResolvedValue({ userId: 'user_admin' });
      mocks.currentUser.mockResolvedValue({
        id: 'user_admin',
        publicMetadata: { role: 'admin' },
      });
      const { requireAdminOrDemoSessionForOrganizerHome } = await freshAuth();
      await expect(
        requireAdminOrDemoSessionForOrganizerHome()
      ).resolves.toEqual({ mode: 'admin', readOnly: false });
    });
  });

  describe('requireCheckinAdminOrDemoSession (#1175)', () => {
    it('signed-in non-staff goes to /unauthorized, not /sign-in', async () => {
      mocks.auth.mockResolvedValue({ userId: 'user_attendee' });
      mocks.currentUser.mockResolvedValue({
        id: 'user_attendee',
        publicMetadata: { role: 'attendee' },
      });
      const { requireCheckinAdminOrDemoSession } = await freshAuth();
      await expect(
        requireCheckinAdminOrDemoSession()
      ).rejects.toMatchObject({
        digest: expect.stringContaining('/unauthorized'),
      });
    });

    it('unauthenticated visitor still goes to /sign-in', async () => {
      mocks.auth.mockResolvedValue({ userId: null });
      mocks.currentUser.mockResolvedValue(null);
      const { requireCheckinAdminOrDemoSession } = await freshAuth();
      await expect(
        requireCheckinAdminOrDemoSession()
      ).rejects.toMatchObject({
        digest: expect.stringContaining('/sign-in'),
      });
    });

    it('checkin staff still gets full access', async () => {
      mocks.auth.mockResolvedValue({ userId: 'user_checkin' });
      mocks.currentUser.mockResolvedValue({
        id: 'user_checkin',
        publicMetadata: { role: 'checkin' },
      });
      const { requireCheckinAdminOrDemoSession } = await freshAuth();
      await expect(requireCheckinAdminOrDemoSession()).resolves.toEqual({
        mode: 'staff',
        readOnly: false,
      });
    });
  });
});
