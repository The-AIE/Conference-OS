/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#387 — connectViaQrAction awaits requireAuth before
 * the rate limiter or any directory read. A denied gate throws and does
 * not reach Prisma.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationFindFirst: vi.fn(),
  resolveDirectoryConnectToken: vi.fn(),
  createDirectoryConnection: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAuth: mocks.requireAuth,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: { findFirst: mocks.registrationFindFirst },
  },
}));

vi.mock('@/lib/directory-connect', () => ({
  resolveDirectoryConnectToken: mocks.resolveDirectoryConnectToken,
  createDirectoryConnection: mocks.createDirectoryConnection,
}));

vi.mock('@/lib/event-features', () => ({
  ATTENDEE_DIRECTORY_FLAG: 'attendeeDirectory',
  isFeatureEnabled: () => true,
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import { connectViaQrAction } from '../../src/app/(public)/events/[eventSlug]/connect/[token]/actions';

const INPUT = { eventSlug: 'acme-2027', token: 'qr-token' };

describe('connectViaQrAction session gate (#387)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue('user_1');
    mocks.eventFindUnique.mockResolvedValue(null);
  });

  it('propagates a denied requireAuth and does not read the event', async () => {
    const denied = new Error('NEXT_REDIRECT');
    mocks.requireAuth.mockRejectedValue(denied);

    await expect(connectViaQrAction(INPUT)).rejects.toBe(denied);
    expect(mocks.requireAuth).toHaveBeenCalledWith('/events/acme-2027/connect');
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
    expect(mocks.resolveDirectoryConnectToken).not.toHaveBeenCalled();
    expect(mocks.createDirectoryConnection).not.toHaveBeenCalled();
  });

  it('reads the event only after requireAuth', async () => {
    const result = await connectViaQrAction(INPUT);

    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.requireAuth.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindUnique.mock.invocationCallOrder[0]
    );
    expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
    expect(mocks.createDirectoryConnection).not.toHaveBeenCalled();
  });
});
