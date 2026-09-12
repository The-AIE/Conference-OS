/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  checkRateLimit: vi.fn(),
  send: vi.fn(),
  after: vi.fn(),
}));

vi.mock('next/server', () => ({ after: mocks.after }));
vi.mock('@/lib/db', () => ({ prisma: { registration: { findUnique: mocks.findUnique } } }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: mocks.checkRateLimit }));
vi.mock('@/lib/registration-confirmation-email', () => ({
  sendRegistrationRecoveryEmail: mocks.send,
}));

import {
  deliverRegistrationRecoveryEmail,
  scheduleRegistrationRecoveryEmail,
} from '@/lib/registrations/recovery-email';

const stored = {
  id: 'reg-1',
  email: ' Jane@Example.com ',
  firstName: 'Jane',
  eventId: 'evt-1',
  event: { name: 'Summit', slug: 'summit' },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findUnique.mockResolvedValue(stored);
  mocks.checkRateLimit.mockResolvedValue({ allowed: true });
  mocks.send.mockResolvedValue({ sent: true });
});

describe('registration recovery email (#2001)', () => {
  it('emails the stored address, throttled to one per event and email per 10 minutes', async () => {
    await expect(deliverRegistrationRecoveryEmail('reg-1', 1_000)).resolves.toBe('sent');

    const [throttle] = mocks.checkRateLimit.mock.calls[0];
    expect(throttle).toMatchObject({
      bucket: 'email:registration-recovery',
      limit: 1,
      windowMs: 600_000,
      failOpenOnBackendError: false,
    });
    // The rate-limit store never holds the address.
    expect(throttle.key).toMatch(/^[0-9a-f]{64}$/);
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'Jane@Example.com',
        eventName: 'Summit',
        eventSlug: 'summit',
        registrationId: 'reg-1',
      })
    );
  });

  it('sends nothing when throttled or when the registration no longer exists', async () => {
    mocks.checkRateLimit.mockResolvedValueOnce({ allowed: false });
    await expect(deliverRegistrationRecoveryEmail('reg-1')).resolves.toBe('throttled');

    mocks.findUnique.mockResolvedValueOnce(null);
    await expect(deliverRegistrationRecoveryEmail('reg-gone')).resolves.toBe('missing');

    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('defers the lookup and send until after the response', async () => {
    scheduleRegistrationRecoveryEmail('reg-1');

    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.findUnique).not.toHaveBeenCalled();
    await mocks.after.mock.calls[0][0]();
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
});
