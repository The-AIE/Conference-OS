/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ scheduleRecovery: vi.fn() }));

vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/registrations/recovery-email', () => ({
  scheduleRegistrationRecoveryEmail: mocks.scheduleRecovery,
}));

import { respondToDuplicateRegistration } from '@/lib/registrations/duplicate-response';
import {
  ALREADY_REGISTERED_CODE,
  ALREADY_REGISTERED_MESSAGE,
  AlreadyRegisteredError,
} from '@/lib/registrations/existing';

const duplicate = new AlreadyRegisteredError('reg-existing');

beforeEach(() => {
  vi.clearAllMocks();
});

describe('respondToDuplicateRegistration (#2001, owner decision 2026-09-12)', () => {
  it('uses the plain message the owner chose', () => {
    expect(ALREADY_REGISTERED_MESSAGE).toBe(
      "You're already registered for this event with this email. We've sent your ticket details to that address."
    );
    expect(ALREADY_REGISTERED_CODE).toBe('ALREADY_REGISTERED');
  });

  it('anonymous caller: explicit message and code, recovery email scheduled, not the owner', () => {
    expect(respondToDuplicateRegistration(duplicate, null, 'jane@example.com')).toEqual({
      error: ALREADY_REGISTERED_MESSAGE,
      code: 'ALREADY_REGISTERED',
      verifiedOwner: false,
    });
    expect(mocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
  });

  it('signed in with a different email: same answer and email, not the owner', () => {
    expect(
      respondToDuplicateRegistration(duplicate, { email: 'other@example.com' }, 'jane@example.com')
    ).toEqual({ error: ALREADY_REGISTERED_MESSAGE, code: 'ALREADY_REGISTERED', verifiedOwner: false });
    expect(mocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
  });

  it('signed in without an email: not the owner', () => {
    expect(respondToDuplicateRegistration(duplicate, { email: null }, 'jane@example.com').verifiedOwner).toBe(false);
  });

  it('verified owner (case and spacing ignored): same answer and email, and may claim', () => {
    expect(
      respondToDuplicateRegistration(duplicate, { email: 'jane@example.com' }, '  Jane@Example.COM ')
    ).toEqual({ error: ALREADY_REGISTERED_MESSAGE, code: 'ALREADY_REGISTERED', verifiedOwner: true });
    expect(mocks.scheduleRecovery).toHaveBeenCalledTimes(1);
    expect(mocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
  });

  it('verified secondary email is the owner; an address outside verifiedEmails is not', () => {
    const ada = {
      email: 'ada@personal.example',
      verifiedEmails: ['ada@personal.example', 'ada@work.example'],
    };
    expect(respondToDuplicateRegistration(duplicate, ada, 'ada@work.example').verifiedOwner).toBe(true);
    expect(respondToDuplicateRegistration(duplicate, ada, 'ada@unverified.example').verifiedOwner).toBe(false);
  });
});
