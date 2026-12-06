/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getAccountMenuItems } from '../../src/lib/account-menu';
import { getProfileRoleSections } from '../../src/lib/profile-role-sections';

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

async function freshAuth() {
  vi.resetModules();
  return import('../../src/lib/auth');
}

describe('CHECKIN role (#5)', () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    process.env.CLERK_SECRET_KEY = 'sk_test_live_configured_key';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_live_configured_key';
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it('UserRole union includes checkin', async () => {
    const authSource = readFileSync(
      join(process.cwd(), 'src/lib/auth.ts'),
      'utf8'
    );
    expect(authSource).toMatch(/export type UserRole[\s\S]*?\| "checkin"/);
  });

  it('requireCheckinOrAdmin allows checkin and admin; rejects attendee', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_checkin' });
    mocks.currentUser.mockResolvedValue({
      id: 'user_checkin',
      publicMetadata: { role: 'checkin' },
    });
    let mod = await freshAuth();
    await expect(mod.requireCheckinOrAdmin('/checkin')).resolves.toBe(
      'user_checkin'
    );

    mocks.auth.mockResolvedValue({ userId: 'user_admin' });
    mocks.currentUser.mockResolvedValue({
      id: 'user_admin',
      publicMetadata: { role: 'admin' },
    });
    mod = await freshAuth();
    await expect(mod.requireCheckinOrAdmin()).resolves.toBe('user_admin');

    mocks.auth.mockResolvedValue({ userId: 'user_attendee' });
    mocks.currentUser.mockResolvedValue({
      id: 'user_attendee',
      publicMetadata: { role: 'attendee' },
    });
    mod = await freshAuth();
    await expect(mod.requireCheckinOrAdmin()).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT'),
    });
  });

  it('requireAdmin rejects checkin role (no general organizer access)', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_checkin' });
    mocks.currentUser.mockResolvedValue({
      id: 'user_checkin',
      publicMetadata: { role: 'checkin' },
    });
    const { requireAdmin } = await freshAuth();
    await expect(requireAdmin()).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT'),
    });
  });

  it('requireAdminOrDemoEvent rejects checkin (no /organizer workspace)', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_checkin' });
    mocks.currentUser.mockResolvedValue({
      id: 'user_checkin',
      publicMetadata: { role: 'checkin' },
    });
    // No demo path — fail closed to unauthorized for non-admin
    vi.doMock('@/lib/db', () => ({
      prisma: {
        event: {
          findUnique: vi.fn().mockResolvedValue({ demoMode: false }),
        },
      },
    }));
    vi.doMock('@/lib/demo-mode-session-server', () => ({
      readDemoSessionCookies: vi.fn().mockResolvedValue({
        active: false,
        eventSlug: null,
      }),
    }));
    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent('some-event')).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT'),
    });
    vi.doUnmock('@/lib/db');
    vi.doUnmock('@/lib/demo-mode-session-server');
  });

  it('requireCheckinOrAdminApi allows checkin and forbids attendee', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_checkin' });
    mocks.currentUser.mockResolvedValue({
      id: 'user_checkin',
      publicMetadata: { role: 'checkin' },
    });
    let mod = await freshAuth();
    await expect(mod.requireCheckinOrAdminApi()).resolves.toBeNull();

    mocks.auth.mockResolvedValue({ userId: 'user_x' });
    mocks.currentUser.mockResolvedValue({
      id: 'user_x',
      publicMetadata: { role: 'reviewer' },
    });
    mod = await freshAuth();
    const forbidden = await mod.requireCheckinOrAdminApi();
    expect(forbidden?.status).toBe(403);
  });

  it('account menu and profile link to /checkin, not /organizer', () => {
    const menu = getAccountMenuItems('checkin');
    expect(menu.find((i) => i.id === 'checkin')?.href).toBe('/checkin');
    expect(menu.some((i) => i.href === '/organizer')).toBe(false);

    const sections = getProfileRoleSections('checkin');
    expect(sections.find((s) => s.id === 'checkin')?.href).toBe('/checkin');
    expect(sections.some((s) => s.href === '/organizer')).toBe(false);
  });

  it('kiosk page is gated with requireCheckinOrAdmin; middleware protects /checkin', () => {
    const kiosk = readFileSync(
      join(process.cwd(), 'src/app/(public)/checkin/[eventSlug]/page.tsx'),
      'utf8'
    );
    expect(kiosk).toContain('requireEventCheckinAccess');
    expect(kiosk).toContain('CheckInApp');

    // Staff home admits checkin/admin OR Demo Mode session (#1116).
    const index = readFileSync(
      join(process.cwd(), 'src/app/(public)/checkin/page.tsx'),
      'utf8'
    );
    expect(index).toContain('resolveCheckinIndexAccess');
    expect(index).toContain('checkinPickerEventIds');
    expect(index).toContain('You are not assigned to check in any event. Ask an organizer for an event assignment.');

    const middleware = readFileSync(
      join(process.cwd(), 'src/lib/middleware/routes.ts'),
      'utf8'
    );
    expect(middleware).toContain('"/checkin"');
    expect(middleware).toContain('"/checkin/(.*)"');
  });

  it('shared check-in staff actions require the event id, not the install-wide role', () => {
    const actions = readFileSync(
      join(process.cwd(), 'src/lib/checkin-staff-actions.ts'),
      'utf8'
    );
    expect(actions).toContain('requireEventCheckinAccess(eventId)');
    expect(actions).not.toContain('requireCheckinOrAdmin');
    expect(actions).not.toMatch(/requireAdmin\(\)/);

    const access = readFileSync(
      join(process.cwd(), 'src/lib/checkin-access.ts'),
      'utf8'
    );
    expect(access).toContain('matchCheckinMembership');
    expect(access).not.toContain('insensitive');
  });
});
